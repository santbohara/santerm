//! Reads the servers in the user's OpenSSH client config, to offer them for import.
//!
//! Only what a saved session can hold is read: `HostName`, `User`, `Port` and
//! `IdentityFile`, plus whether a jump host or proxy is needed. `Match` blocks
//! are skipped. As in OpenSSH, the first value found for a setting wins.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// Includes nested deeper than this are ignored (OpenSSH allows 16).
const MAX_INCLUDES: usize = 16;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigHost {
    /// The name after `Host`.
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub private_key_path: Option<String>,
    /// Reached through a jump host or proxy command, which SanTerm can't use.
    pub needs_proxy: bool,
}

struct Setting {
    /// The `Host` lines this is under; none for the whole file.
    /// An `Include` inside a `Host` block is limited by both.
    hosts: Vec<Vec<String>>,
    key: String,
    value: String,
}

/// The servers in `~/.ssh/config`. Empty if there is no such file.
pub fn read(home: &Path, user: &str) -> Vec<ConfigHost> {
    let mut found = Reader { ssh_dir: home.join(".ssh"), home: home.to_path_buf(), settings: Vec::new(), names: Vec::new() };
    found.file(&home.join(".ssh").join("config"), &[], 0);
    found.names.iter().map(|name| found.host(name, user)).collect()
}

struct Reader {
    ssh_dir: PathBuf,
    home: PathBuf,
    settings: Vec<Setting>,
    names: Vec<String>,
}

impl Reader {
    fn file(&mut self, path: &Path, outer: &[Vec<String>], depth: usize) {
        let Ok(bytes) = std::fs::read(path) else { return };
        let mut hosts = outer.to_vec();
        let mut skipping = false;
        for line in String::from_utf8_lossy(&bytes).lines() {
            let Some((key, args)) = parse_line(line) else { continue };
            match key.as_str() {
                "host" => {
                    skipping = false;
                    for name in &args {
                        if !name.contains(['*', '?', '!']) && !self.names.contains(name) {
                            self.names.push(name.clone());
                        }
                    }
                    hosts = outer.to_vec();
                    hosts.push(args);
                }
                "match" => skipping = true,
                _ if skipping => {}
                "include" if depth < MAX_INCLUDES => {
                    for pattern in &args {
                        for file in self.included(pattern) {
                            self.file(&file, &hosts, depth + 1);
                        }
                    }
                }
                _ => {
                    if let Some(value) = args.into_iter().next() {
                        self.settings.push(Setting { hosts: hosts.clone(), key, value });
                    }
                }
            }
        }
    }

    /// The files an `Include` names. Wildcards work in the file name only.
    fn included(&self, pattern: &str) -> Vec<PathBuf> {
        let path = self.ssh_dir.join(self.expand_home(pattern));
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return Vec::new() };
        if !name.contains(['*', '?']) {
            return vec![path];
        }
        let Some(entries) = path.parent().and_then(|dir| std::fs::read_dir(dir).ok()) else { return Vec::new() };
        let mut files: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| e.file_name().to_str().is_some_and(|n| wildcard(name, n) && (!n.starts_with('.') || name.starts_with('.'))))
            .map(|e| e.path())
            .collect();
        files.sort();
        files
    }

    fn expand_home(&self, path: &str) -> PathBuf {
        match path.strip_prefix("~/") {
            Some(rest) => self.home.join(rest),
            None => PathBuf::from(path),
        }
    }

    fn setting(&self, name: &str, key: &str) -> Option<&str> {
        self.settings
            .iter()
            .find(|s| s.key == key && s.hosts.iter().all(|patterns| applies(patterns, name)))
            .map(|s| s.value.as_str())
    }

    fn host(&self, name: &str, user: &str) -> ConfigHost {
        let is_set = |key| self.setting(name, key).is_some_and(|v| !v.eq_ignore_ascii_case("none"));
        ConfigHost {
            name: name.to_string(),
            host: self.setting(name, "hostname").unwrap_or("%h").replace("%h", name),
            port: self.setting(name, "port").and_then(|p| p.parse().ok()).filter(|p| *p != 0).unwrap_or(22),
            username: self.setting(name, "user").unwrap_or(user).to_string(),
            private_key_path: self.setting(name, "identityfile").and_then(|p| self.key_path(p)),
            needs_proxy: is_set("proxyjump") || is_set("proxycommand"),
        }
    }

    /// `None` leaves SanTerm to try the usual keys in `~/.ssh`.
    fn key_path(&self, value: &str) -> Option<String> {
        if value.eq_ignore_ascii_case("none") {
            return None;
        }
        let value = value.replace("%d", &self.home.to_string_lossy());
        // Other tokens depend on the connection.
        (!value.contains('%')).then(|| self.expand_home(&value).to_string_lossy().into_owned())
    }
}

/// Splits `Key value "quoted value"` or `Key=value`. The key is lower-cased.
fn parse_line(line: &str) -> Option<(String, Vec<String>)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let end = line.find(|c: char| c.is_whitespace() || c == '=')?;
    let rest = line[end..].trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest);

    let mut args = Vec::new();
    let mut chars = rest.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
        } else if c == '#' {
            break;
        } else {
            let mut arg = String::new();
            let mut quoted = false;
            while let Some(&c) = chars.peek() {
                if c == '"' {
                    quoted = !quoted;
                } else if c.is_whitespace() && !quoted {
                    break;
                } else {
                    arg.push(c);
                }
                chars.next();
            }
            if !arg.is_empty() {
                args.push(arg);
            }
        }
    }
    (!args.is_empty()).then(|| (line[..end].to_ascii_lowercase(), args))
}

/// Whether a `Host` line covers `name`. A matching `!pattern` rules it out.
fn applies(patterns: &[String], name: &str) -> bool {
    let mut matched = false;
    for pattern in patterns {
        match pattern.strip_prefix('!') {
            Some(not) if wildcard(not, name) => return false,
            Some(_) => {}
            None => matched |= wildcard(pattern, name),
        }
    }
    matched
}

/// `*` stands for any run of characters and `?` for one.
fn wildcard(pattern: &str, text: &str) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    let (mut i, mut j) = (0, 0);
    // Where to go back to: the last `*`, and how much of the text it has taken.
    let mut star: Option<(usize, usize)> = None;
    while j < t.len() {
        if i < p.len() && p[i] == '*' {
            star = Some((i, j));
            i += 1;
        } else if i < p.len() && (p[i] == '?' || p[i] == t[j]) {
            i += 1;
            j += 1;
        } else if let Some((at, taken)) = star {
            star = Some((at, taken + 1));
            i = at + 1;
            j = taken + 1;
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Home(PathBuf);
    impl Home {
        fn new(name: &str, files: &[(&str, &str)]) -> Self {
            let home = std::env::temp_dir().join(format!("santerm-sshconfig-{}-{name}", std::process::id()));
            for (file, text) in files {
                let path = home.join(".ssh").join(file);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, text).unwrap();
            }
            Self(home)
        }
        fn read(&self) -> Vec<ConfigHost> {
            read(&self.0, "me")
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn no_config_is_no_servers() {
        assert!(Home::new("none", &[]).read().is_empty());
    }

    #[test]
    fn reads_servers_with_defaults_from_wildcards() {
        let home = Home::new(
            "basic",
            &[(
                "config",
                "# servers\nHost web db !old\n  HostName %h.example.com\n  User=deploy\n\nHOST \"nas\" # at home\n\tport 2222\n  IdentityFile ~/.ssh/nas key\nHost *\n  User fallback\n  Port 22022\n  IdentityFile \"~/.ssh/my key\"\n",
            )],
        );
        let key = |name: &str| Some(home.0.join(".ssh").join(name).to_string_lossy().into_owned());
        let host = |name: &str, host: &str, port, username: &str, key| ConfigHost {
            name: name.into(),
            host: host.into(),
            port,
            username: username.into(),
            private_key_path: key,
            needs_proxy: false,
        };
        assert_eq!(
            home.read(),
            [
                host("web", "web.example.com", 22022, "deploy", key("my key")),
                host("db", "db.example.com", 22022, "deploy", key("my key")),
                host("nas", "nas", 2222, "fallback", key("nas")),
            ]
        );
    }

    #[test]
    fn unset_values_use_the_ssh_defaults() {
        let home = Home::new("defaults", &[("config", "Host plain\nPort nonsense\nIdentityFile /keys/%r\n")]);
        let plain = &home.read()[0];
        assert_eq!((plain.host.as_str(), plain.port, plain.username.as_str()), ("plain", 22, "me"));
        assert_eq!(plain.private_key_path, None);
    }

    #[test]
    fn marks_servers_behind_a_proxy() {
        let text = "Host in\nProxyJump gate\nHost out\nProxyJump none\nHost cmd\nProxyCommand nc %h %p\n";
        let flags: Vec<bool> = Home::new("proxy", &[("config", text)]).read().iter().map(|h| h.needs_proxy).collect();
        assert_eq!(flags, [true, false, true]);
    }

    #[test]
    fn follows_includes_and_skips_match_blocks() {
        let home = Home::new(
            "include",
            &[
                ("config", "Include conf.d/*.conf\nInclude config\nMatch user root\n  Port 1\nHost last\n  Port 3\n"),
                ("conf.d/a.conf", "Host a\n  Port 10\n"),
                ("conf.d/b.conf", "Host b\n  Port 20\n"),
                ("conf.d/c.txt", "Host c\n"),
            ],
        );
        let ports: Vec<(String, u16)> = home.read().into_iter().map(|h| (h.name, h.port)).collect();
        assert_eq!(ports, [("a".into(), 10), ("b".into(), 20), ("last".into(), 3)]);
    }

    #[test]
    fn matches_wildcards() {
        for (pattern, text, expected) in [
            ("*", "", true),
            ("*.example.com", "a.b.example.com", true),
            ("web-??", "web-01", true),
            ("web-??", "web-1", false),
            ("a*b*c", "axxbyyc", true),
            ("a*b*c", "axxbyy", false),
        ] {
            assert_eq!(wildcard(pattern, text), expected, "{pattern} {text}");
        }
        assert!(!applies(&["*".into(), "!secret".into()], "secret"));
    }
}
