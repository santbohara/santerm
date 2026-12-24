//! Everything SanTerm saves: sessions, recent connections, trusted host keys and
//! saved passwords, all in one encrypted file (`vault.json`, see [`crate::vault`]).
//!
//! The data key is protected by the OS keychain, or by a master password. If
//! there is no usable keychain, the user chooses a password or skips saving.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::error::{AppError, Result};
use crate::keystore::KeyStore;
use crate::model::{AuthMethod, KnownHost, Recent, SavedTab, SecretKind, Session, Snippet, VaultInfo, VaultState};
use crate::vault::{self, Envelope, KdfParams, Key, Mode, VaultError};

/// How many recent connections to keep; the least recently used are dropped.
const MAX_RECENTS: usize = 50;
const VAULT_FILE: &str = "vault.json";
/// Files from before SanTerm encrypted its data. They are imported once, then wiped.
const LEGACY_FILES: [&str; 3] = ["sessions.json", "recents.json", "known_hosts.json"];
pub const MIN_PASSWORD_CHARS: usize = 10;
const MAX_PASSWORD_BYTES: usize = 1024;

// What is stored

#[derive(Serialize, Deserialize, Clone, Default)]
struct Data {
    #[serde(default)]
    sessions: Vec<Session>,
    #[serde(default)]
    recents: Vec<Recent>,
    #[serde(default)]
    known_hosts: HashMap<String, KnownHost>,
    #[serde(default)]
    secrets: HashMap<String, StoredSecrets>,
    #[serde(default)]
    snippets: Vec<Snippet>,
    #[serde(default)]
    tabs: Vec<SavedTab>,
}

/// A session's saved password and key passphrase. Wiped from memory when dropped.
#[derive(Serialize, Deserialize, Clone, Default, Zeroize, ZeroizeOnDrop)]
struct StoredSecrets {
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    passphrase: Option<String>,
}

/// What to do with one saved secret when saving a session.
pub enum SecretChange {
    Keep,
    Set(Zeroizing<String>),
    Clear,
}

fn encode(data: &Data) -> Result<Zeroizing<Vec<u8>>> {
    Ok(Zeroizing::new(serde_json::to_vec(data)?))
}

fn decode(plain: &[u8]) -> std::result::Result<Data, VaultError> {
    serde_json::from_slice(plain).map_err(|_| VaultError::Malformed)
}

fn vault_err(e: VaultError) -> AppError {
    AppError::msg(e.to_string())
}

// The store

enum Phase {
    /// The app has started but the vault hasn't been looked at yet.
    Opening,
    /// Open. The key is held in memory only while the app is unlocked.
    Ready { dek: Key, env: Envelope },
    /// A master-password vault waiting for the password.
    Locked { env: Envelope },
    /// No vault yet and no usable keychain: needs a master password (or a skip).
    /// Carries why the keychain couldn't be used, if known.
    Setup(Option<String>),
    /// The user chose not to save anything. Nothing is written to disk.
    Memory,
    /// A vault exists but can't be opened.
    Broken(String),
}

struct Inner {
    phase: Phase,
    data: Data,
    failed_unlocks: u32,
    blocked_until: Option<Instant>,
}

pub struct Store {
    dir: PathBuf,
    keys: Box<dyn KeyStore>,
    kdf: KdfParams,
    /// Whether the keychain worked the last time it was tried (`None`: not tried yet).
    keychain_ok: Mutex<Option<bool>>,
    inner: Mutex<Inner>,
}

/// Files from an older SanTerm that were imported and can now be wiped.
#[derive(Default)]
struct Legacy {
    files: Vec<PathBuf>,
    keychain: Vec<(String, SecretKind)>,
}

impl Store {
    #[cfg(test)]
    pub fn open_with(dir: PathBuf, keys: Box<dyn KeyStore>, kdf: KdfParams) -> Self {
        let store = Self::unopened(dir, keys, kdf);
        store.reload();
        store
    }

    /// A store that hasn't opened anything yet. Call [`Store::reload`] on a
    /// background thread so a slow keychain doesn't block the window.
    pub fn unopened(dir: PathBuf, keys: Box<dyn KeyStore>, kdf: KdfParams) -> Self {
        Self {
            dir,
            keys,
            kdf,
            keychain_ok: Mutex::new(None),
            inner: Mutex::new(Inner { phase: Phase::Opening, data: Data::default(), failed_unlocks: 0, blocked_until: None }),
        }
    }

    /// A store that keeps everything in memory and writes nothing. For tests.
    #[cfg(test)]
    pub fn memory() -> Self {
        struct NoKeys;
        impl KeyStore for NoKeys {
            fn get(&self) -> std::result::Result<Option<Key>, String> {
                Err("unused".into())
            }
            fn set(&self, _: &Key) -> std::result::Result<(), String> {
                Err("unused".into())
            }
            fn delete(&self) {}
            fn legacy_secret(&self, _: &str, _: SecretKind) -> Option<Zeroizing<String>> {
                None
            }
            fn legacy_delete(&self, _: &str, _: SecretKind) {}
        }
        Self {
            dir: PathBuf::new(),
            keys: Box::new(NoKeys),
            kdf: KdfParams::STRONG,
            keychain_ok: Mutex::new(None),
            inner: Mutex::new(Inner { phase: Phase::Memory, data: Data::default(), failed_unlocks: 0, blocked_until: None }),
        }
    }

    fn vault_path(&self) -> PathBuf {
        self.dir.join(VAULT_FILE)
    }

    // Opening

    /// (Re)reads the vault from disk and works out what state it is in.
    pub fn reload(&self) {
        let (phase, data) = self.load_phase();
        let mut inner = self.inner.lock().unwrap();
        inner.phase = phase;
        inner.data = data;
        inner.failed_unlocks = 0;
        inner.blocked_until = None;
        drop(inner);

        // Checked here, off the lock: a locked keychain can be slow to answer.
        if self.keychain_ok.lock().unwrap().is_none() {
            let ok = self.keys.get().is_ok();
            *self.keychain_ok.lock().unwrap() = Some(ok);
        }
    }

    fn load_phase(&self) -> (Phase, Data) {
        if let Err(e) = ensure_private_dir(&self.dir) {
            return (Phase::Broken(format!("Couldn't open SanTerm's data folder: {e}")), Data::default());
        }
        let path = self.vault_path();
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return self.first_run(),
            Err(e) => return (Phase::Broken(format!("Couldn't read the saved-data file: {e}")), Data::default()),
        };
        let env = match Envelope::parse(&bytes) {
            Ok(env) => env,
            Err(e) => return (Phase::Broken(e.to_string()), Data::default()),
        };
        match env.mode() {
            Mode::Password => (Phase::Locked { env }, Data::default()),
            Mode::Keychain => match self.keys.get() {
                Ok(Some(dek)) => match env.open(&dek).and_then(|plain| decode(&plain)) {
                    Ok(data) => (Phase::Ready { dek, env }, data),
                    Err(_) => (
                        Phase::Broken(
                            "The key in your system keychain doesn't open the saved data, or the file was modified.".into(),
                        ),
                        Data::default(),
                    ),
                },
                Ok(None) => (
                    Phase::Broken(
                        "The encryption key is no longer in your system keychain (it was cleared or this is a different account), so the saved data can't be opened."
                            .into(),
                    ),
                    Data::default(),
                ),
                Err(e) => (
                    Phase::Broken(format!("The system keychain isn't available ({e}). Start it and try again.")),
                    Data::default(),
                ),
            },
        }
    }

    /// No vault yet: protect it with the keychain if there is one, otherwise ask the user.
    fn first_run(&self) -> (Phase, Data) {
        let Ok(dek) = vault::random_key() else {
            return (Phase::Broken(VaultError::Random.to_string()), Data::default());
        };
        if let Err(why) = self.keys.set(&dek) {
            *self.keychain_ok.lock().unwrap() = Some(false);
            return (Phase::Setup(Some(why)), Data::default());
        }
        *self.keychain_ok.lock().unwrap() = Some(true);

        let mut data = Data::default();
        let legacy = self.read_legacy(&mut data);
        let created = (|| -> Result<Envelope> {
            let env = Envelope::create_keychain(&dek, &encode(&data)?).map_err(vault_err)?;
            self.write_and_verify(&env, &dek)?;
            Ok(env)
        })();
        match created {
            Ok(env) => {
                self.wipe_legacy(&legacy);
                (Phase::Ready { dek, env }, data)
            }
            Err(e) => {
                self.keys.delete();
                (Phase::Broken(format!("Couldn't create the encrypted store: {e}")), Data::default())
            }
        }
    }

    /// Writes the vault and checks it opens before the old data is removed.
    fn write_and_verify(&self, env: &Envelope, dek: &Key) -> Result<()> {
        let path = self.vault_path();
        write_private(&path, &env.to_bytes())?;
        let reread = fs::read(&path)?;
        Envelope::parse(&reread)
            .and_then(|e| e.open(dek))
            .map_err(|_| AppError::msg("The encrypted file didn't verify after writing."))?;
        Ok(())
    }

    // Legacy (pre-encryption) files

    /// Imports the plaintext files and keychain passwords of older versions.
    /// Files that can't be read are left alone, never deleted.
    fn read_legacy(&self, data: &mut Data) -> Legacy {
        let mut legacy = Legacy::default();

        if let Some(sessions) = read_legacy_json::<Vec<Session>>(&self.dir.join("sessions.json")) {
            legacy.files.push(self.dir.join("sessions.json"));
            for mut session in sessions {
                if data.sessions.iter().any(|s| s.id == session.id) {
                    continue;
                }
                let mut saved = StoredSecrets::default();
                for kind in [SecretKind::Password, SecretKind::Passphrase] {
                    let flagged = match kind {
                        SecretKind::Password => session.has_password,
                        SecretKind::Passphrase => session.has_passphrase,
                    };
                    if !flagged {
                        continue;
                    }
                    match self.keys.legacy_secret(&session.id, kind) {
                        Some(value) => {
                            legacy.keychain.push((session.id.clone(), kind));
                            match kind {
                                SecretKind::Password => saved.password = Some(value.to_string()),
                                SecretKind::Passphrase => saved.passphrase = Some(value.to_string()),
                            }
                        }
                        None => match kind {
                            SecretKind::Password => session.has_password = false,
                            SecretKind::Passphrase => session.has_passphrase = false,
                        },
                    }
                }
                if saved.password.is_some() || saved.passphrase.is_some() {
                    data.secrets.insert(session.id.clone(), saved);
                }
                data.sessions.push(session);
            }
        }
        if let Some(recents) = read_legacy_json::<Vec<Recent>>(&self.dir.join("recents.json")) {
            legacy.files.push(self.dir.join("recents.json"));
            for recent in recents {
                if !data.recents.iter().any(|r| r.id == recent.id) {
                    data.recents.push(recent);
                }
            }
            data.recents.sort_by(|a, b| b.last_used.cmp(&a.last_used));
            data.recents.truncate(MAX_RECENTS);
        }
        if let Some(hosts) = read_legacy_json::<HashMap<String, KnownHost>>(&self.dir.join("known_hosts.json")) {
            legacy.files.push(self.dir.join("known_hosts.json"));
            for (key, host) in hosts {
                data.known_hosts.entry(key).or_insert(host);
            }
        }
        legacy
    }

    /// Overwrites and deletes the imported plaintext. Overwriting can't be
    /// guaranteed on SSDs or copy-on-write file systems.
    fn wipe_legacy(&self, legacy: &Legacy) {
        for file in &legacy.files {
            wipe_and_remove(file);
        }
        for name in LEGACY_FILES {
            wipe_and_remove(&self.dir.join(name).with_extension("json.tmp"));
        }
        for (id, kind) in &legacy.keychain {
            self.keys.legacy_delete(id, *kind);
        }
    }

    // State and lock screen

    pub fn info(&self) -> VaultInfo {
        self.info_of(&self.inner.lock().unwrap())
    }

    fn info_of(&self, inner: &Inner) -> VaultInfo {
        let (state, mode, message) = match &inner.phase {
            Phase::Ready { env, .. } => (VaultState::Ready, Some(env.mode()), None),
            Phase::Locked { env } => (VaultState::Locked, Some(env.mode()), None),
            Phase::Opening => (VaultState::Opening, None, None),
            Phase::Setup(why) => (VaultState::Setup, None, why.clone()),
            Phase::Memory => (VaultState::Memory, None, None),
            Phase::Broken(why) => (VaultState::Broken, None, Some(why.clone())),
        };
        let keychain_available = match &inner.phase {
            Phase::Ready { env, .. } if env.mode() == Mode::Keychain => true,
            Phase::Ready { .. } => self.keychain_ok.lock().unwrap().unwrap_or(false),
            _ => false,
        };
        VaultInfo { state, mode, keychain_available, message }
    }

    /// Why the data can't be used right now, as a message for the user.
    fn unusable(phase: &Phase) -> AppError {
        AppError::msg(match phase {
            Phase::Opening => "SanTerm is still opening your saved data. Try again in a moment.",
            Phase::Locked { .. } => "SanTerm is locked. Enter your master password to continue.",
            Phase::Setup(_) => "Choose how to protect your saved data first.",
            Phase::Broken(_) => "Your saved data can't be opened. See the message on the start screen.",
            Phase::Ready { .. } | Phase::Memory => "That isn't available right now.",
        })
    }

    /// Fails unless sessions can be opened and saved (open, or memory-only).
    pub fn ensure_usable(&self) -> Result<()> {
        let inner = self.inner.lock().unwrap();
        match inner.phase {
            Phase::Ready { .. } | Phase::Memory => Ok(()),
            _ => Err(Self::unusable(&inner.phase)),
        }
    }

    /// Tries a master password. Repeated failures slow down further attempts.
    pub fn unlock(&self, password: &str) -> Result<VaultInfo> {
        let env = {
            let inner = self.inner.lock().unwrap();
            if let Some(until) = inner.blocked_until {
                let now = Instant::now();
                if until > now {
                    let secs = (until - now).as_secs() + 1;
                    return Err(AppError::msg(format!("Too many wrong passwords. Try again in {secs} seconds.")));
                }
            }
            match &inner.phase {
                Phase::Locked { env } => env.clone(),
                Phase::Ready { .. } => return Ok(self.info_of(&inner)),
                other => return Err(Self::unusable(other)),
            }
        };

        // The slow key derivation runs without holding the lock.
        let opened = env.unwrap_key(password).and_then(|dek| {
            let plain = env.open(&dek)?;
            Ok((dek, plain))
        });

        let mut inner = self.inner.lock().unwrap();
        match opened {
            Ok((dek, plain)) => {
                let data = decode(&plain).map_err(vault_err)?;
                inner.data = data;
                inner.phase = Phase::Ready { dek, env };
                inner.failed_unlocks = 0;
                inner.blocked_until = None;
                Ok(self.info_of(&inner))
            }
            Err(VaultError::Authentication) => {
                inner.failed_unlocks += 1;
                if inner.failed_unlocks >= 3 {
                    let secs = (1u64 << (inner.failed_unlocks - 3).min(5)).min(30);
                    inner.blocked_until = Some(Instant::now() + Duration::from_secs(secs));
                }
                Err(AppError::msg("Wrong password."))
            }
            Err(e) => Err(vault_err(e)),
        }
    }

    /// Forgets the data key and everything decrypted. Needs a master password.
    pub fn lock(&self) -> Result<VaultInfo> {
        let mut inner = self.inner.lock().unwrap();
        let env = match &inner.phase {
            Phase::Ready { env, .. } if env.mode() == Mode::Password => env.clone(),
            Phase::Locked { .. } => return Ok(self.info_of(&inner)),
            Phase::Ready { .. } => {
                return Err(AppError::msg("There's no master password to lock with. Set one in Security first."))
            }
            other => return Err(Self::unusable(other)),
        };
        inner.phase = Phase::Locked { env };
        inner.data = Data::default();
        Ok(self.info_of(&inner))
    }

    /// Sets, or changes, the master password. The data key is replaced too.
    ///
    /// * First run without a keychain: creates the vault.
    /// * Protected by the keychain: moves the key out of it, under the password.
    /// * Already password-protected: `current` must be given and correct.
    pub fn set_password(&self, new: &str, current: Option<&str>) -> Result<VaultInfo> {
        validate_password(new)?;
        let mut inner = self.inner.lock().unwrap();

        let (mut data, was_keychain, importing) = match &inner.phase {
            Phase::Ready { env, .. } if env.mode() == Mode::Password => {
                let current = current.ok_or_else(|| AppError::msg("Enter your current password."))?;
                env.unwrap_key(current)
                    .map_err(|_| AppError::msg("The current password is wrong."))?;
                (inner.data.clone(), false, false)
            }
            Phase::Ready { .. } => (inner.data.clone(), true, false),
            Phase::Memory => (inner.data.clone(), false, true),
            Phase::Setup(_) => (Data::default(), false, true),
            other => return Err(Self::unusable(other)),
        };
        let legacy = if importing { self.read_legacy(&mut data) } else { Legacy::default() };

        let dek = vault::random_key().map_err(vault_err)?;
        let env = Envelope::create_password(&dek, new, self.kdf, &encode(&data)?).map_err(vault_err)?;
        self.write_and_verify(&env, &dek)?;
        if was_keychain {
            self.keys.delete();
        }
        self.wipe_legacy(&legacy);

        inner.data = data;
        inner.phase = Phase::Ready { dek, env };
        Ok(self.info_of(&inner))
    }

    /// Goes back to keychain protection. Needs the current password and a working keychain.
    pub fn remove_password(&self, current: &str) -> Result<VaultInfo> {
        let mut inner = self.inner.lock().unwrap();
        match &inner.phase {
            Phase::Ready { env, .. } if env.mode() == Mode::Password => {
                env.unwrap_key(current)
                    .map_err(|_| AppError::msg("The current password is wrong."))?;
            }
            Phase::Ready { .. } => return Err(AppError::msg("There's no master password to remove.")),
            other => return Err(Self::unusable(other)),
        }

        let dek = vault::random_key().map_err(vault_err)?;
        let stored = self.keys.set(&dek);
        // Keep the "keychain available" answer current; it was only checked at startup.
        *self.keychain_ok.lock().unwrap() = Some(stored.is_ok());
        stored.map_err(|e| {
            AppError::msg(format!("Can't remove the password: the system keychain isn't available ({e})."))
        })?;
        let env = Envelope::create_keychain(&dek, &encode(&inner.data)?).map_err(vault_err);
        let result = env.and_then(|env| self.write_and_verify(&env, &dek).map(|()| env));
        match result {
            Ok(env) => {
                inner.phase = Phase::Ready { dek, env };
                Ok(self.info_of(&inner))
            }
            Err(e) => {
                // The password-protected file is still in place; drop the unused key.
                self.keys.delete();
                Err(e)
            }
        }
    }

    /// "Continue without saving": nothing will be written to disk this run.
    pub fn skip_setup(&self) -> Result<VaultInfo> {
        let mut inner = self.inner.lock().unwrap();
        match inner.phase {
            Phase::Setup(_) | Phase::Broken(_) => {
                inner.phase = Phase::Memory;
                inner.data = Data::default();
                Ok(self.info_of(&inner))
            }
            Phase::Memory => Ok(self.info_of(&inner)),
            _ => Err(Self::unusable(&inner.phase)),
        }
    }

    /// Looks again (the keychain may have started since). Only when stuck.
    pub fn retry(&self) -> VaultInfo {
        let stuck = matches!(self.inner.lock().unwrap().phase, Phase::Setup(_) | Phase::Broken(_));
        if stuck {
            self.reload();
        }
        self.info()
    }

    /// Gives up on an unreadable vault and starts fresh. The old file is kept
    /// next to the new one, never deleted.
    pub fn reset(&self) -> Result<VaultInfo> {
        if !matches!(self.inner.lock().unwrap().phase, Phase::Broken(_)) {
            return Err(AppError::msg("There's nothing to reset."));
        }
        let path = self.vault_path();
        if path.exists() {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_secs());
            fs::rename(&path, self.dir.join(format!("{VAULT_FILE}.unreadable-{stamp}")))?;
        }
        self.reload();
        Ok(self.info())
    }

    // Reading and changing the data

    /// Applies `change` to a copy of the data and writes it. Only when the write
    /// succeeds does the change take effect, so memory and disk never disagree.
    fn mutate<R>(&self, change: impl FnOnce(&mut Data) -> Result<R>) -> Result<R> {
        let mut inner = self.inner.lock().unwrap();
        if !matches!(inner.phase, Phase::Ready { .. } | Phase::Memory) {
            return Err(Self::unusable(&inner.phase));
        }
        let mut next = inner.data.clone();
        let out = change(&mut next)?;

        let sealed = match &inner.phase {
            Phase::Ready { dek, env } => Some(env.with_data(dek, &encode(&next)?).map_err(vault_err)?),
            _ => None,
        };
        if let Some(env) = sealed {
            write_private(&self.vault_path(), &env.to_bytes())?;
            if let Phase::Ready { env: current, .. } = &mut inner.phase {
                *current = env;
            }
        }
        inner.data = next;
        Ok(out)
    }

    fn read<R>(&self, get: impl FnOnce(&Data) -> R) -> R {
        get(&self.inner.lock().unwrap().data)
    }

    // Sessions

    pub fn sessions(&self) -> Vec<Session> {
        self.read(|d| d.sessions.clone())
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn session(&self, id: &str) -> Option<Session> {
        self.read(|d| d.sessions.iter().find(|s| s.id == id).cloned())
    }

    /// Saves a session and its secrets together. The saved-password flags on
    /// the returned session reflect what is actually stored.
    pub fn save_session(
        &self,
        mut session: Session,
        password: SecretChange,
        passphrase: SecretChange,
    ) -> Result<Session> {
        self.mutate(|d| {
            let mut secrets = d.secrets.remove(&session.id).unwrap_or_default();
            match password {
                SecretChange::Keep => {}
                SecretChange::Set(v) => secrets.password = Some(v.to_string()),
                SecretChange::Clear => secrets.password = None,
            }
            match passphrase {
                SecretChange::Keep => {}
                SecretChange::Set(v) => secrets.passphrase = Some(v.to_string()),
                SecretChange::Clear => secrets.passphrase = None,
            }
            // Don't keep a secret for a sign-in method the session no longer uses.
            if session.auth != AuthMethod::Password {
                secrets.password = None;
            }
            if session.auth != AuthMethod::Key {
                secrets.passphrase = None;
            }
            session.has_password = secrets.password.is_some();
            session.has_passphrase = secrets.passphrase.is_some();
            if session.has_password || session.has_passphrase {
                d.secrets.insert(session.id.clone(), secrets);
            }

            match d.sessions.iter_mut().find(|s| s.id == session.id) {
                Some(existing) => *existing = session.clone(),
                None => d.sessions.push(session.clone()),
            }
            Ok(session.clone())
        })
    }

    pub fn remove_session(&self, id: &str) -> Result<()> {
        self.mutate(|d| {
            d.sessions.retain(|s| s.id != id);
            d.secrets.remove(id);
            Ok(())
        })
    }

    /// A saved password or passphrase, if there is one.
    pub fn secret(&self, profile_id: &str, kind: SecretKind) -> Option<Zeroizing<String>> {
        self.read(|d| {
            let saved = d.secrets.get(profile_id)?;
            match kind {
                SecretKind::Password => saved.password.clone(),
                SecretKind::Passphrase => saved.passphrase.clone(),
            }
            .map(Zeroizing::new)
        })
    }

    /// Saves what the user just typed, after it worked ("remember this").
    pub fn remember_secrets(
        &self,
        profile_id: &str,
        auth: AuthMethod,
        password: Option<&str>,
        passphrase: Option<&str>,
    ) -> Result<()> {
        self.mutate(|d| {
            let Some(index) = d.sessions.iter().position(|s| s.id == profile_id) else {
                return Ok(());
            };
            let mut secrets = d.secrets.remove(profile_id).unwrap_or_default();
            if auth == AuthMethod::Password {
                if let Some(pw) = password.filter(|p| !p.is_empty()) {
                    secrets.password = Some(pw.to_string());
                }
            }
            if auth == AuthMethod::Key {
                if let Some(pp) = passphrase.filter(|p| !p.is_empty()) {
                    secrets.passphrase = Some(pp.to_string());
                }
            }
            d.sessions[index].has_password = secrets.password.is_some();
            d.sessions[index].has_passphrase = secrets.passphrase.is_some();
            if secrets.password.is_some() || secrets.passphrase.is_some() {
                d.secrets.insert(profile_id.to_string(), secrets);
            }
            Ok(())
        })
    }

    // Recent connections

    /// Newest first.
    pub fn recents(&self) -> Vec<Recent> {
        self.read(|d| d.recents.clone())
    }

    /// Records a successful connection: adds the server or, if it is already
    /// listed, refreshes it. Returns the updated list, newest first.
    #[allow(clippy::too_many_arguments)]
    pub fn touch_recent(
        &self,
        host: &str,
        port: u16,
        username: &str,
        auth: AuthMethod,
        private_key_path: Option<String>,
        start_dir: Option<String>,
        now: u64,
    ) -> Result<Vec<Recent>> {
        let id = recent_id(username, host, port);
        self.mutate(|d| {
            let all = &mut d.recents;
            let uses = all.iter().find(|r| r.id == id).map_or(0, |r| r.uses).saturating_add(1);
            all.retain(|r| r.id != id);
            all.insert(
                0,
                Recent {
                    id,
                    host: host.to_string(),
                    port,
                    username: username.to_string(),
                    auth,
                    private_key_path,
                    start_dir,
                    last_used: now,
                    uses,
                },
            );
            // Keep the list ordered even if the clock went backwards.
            all.sort_by(|a, b| b.last_used.cmp(&a.last_used));
            all.truncate(MAX_RECENTS);
            Ok(all.clone())
        })
    }

    pub fn remove_recent(&self, id: &str) -> Result<Vec<Recent>> {
        self.mutate(|d| {
            d.recents.retain(|r| r.id != id);
            Ok(d.recents.clone())
        })
    }

    pub fn clear_recents(&self) -> Result<()> {
        self.mutate(|d| {
            d.recents.clear();
            Ok(())
        })
    }

    // Snippets, and the tabs to reopen

    pub fn snippets(&self) -> Vec<Snippet> {
        self.read(|d| d.snippets.clone())
    }

    /// Adds a snippet, or replaces the one with its id.
    pub fn save_snippet(&self, snippet: Snippet) -> Result<Vec<Snippet>> {
        self.mutate(|d| {
            match d.snippets.iter_mut().find(|s| s.id == snippet.id) {
                Some(existing) => *existing = snippet,
                None => d.snippets.push(snippet),
            }
            Ok(d.snippets.clone())
        })
    }

    pub fn remove_snippet(&self, id: &str) -> Result<Vec<Snippet>> {
        self.mutate(|d| {
            d.snippets.retain(|s| s.id != id);
            Ok(d.snippets.clone())
        })
    }

    pub fn tabs(&self) -> Vec<SavedTab> {
        self.read(|d| d.tabs.clone())
    }

    pub fn set_tabs(&self, tabs: Vec<SavedTab>) -> Result<()> {
        // The file is written in full each time, so skip it when nothing changed.
        if self.read(|d| d.tabs == tabs) {
            return Ok(());
        }
        self.mutate(|d| {
            d.tabs = tabs;
            Ok(())
        })
    }

    // Known hosts

    pub fn known_host(&self, host: &str, port: u16) -> Option<KnownHost> {
        self.read(|d| d.known_hosts.get(&host_key(host, port)).cloned())
    }

    pub fn trust_host(&self, host: &str, port: u16, key: KnownHost) -> Result<()> {
        self.mutate(|d| {
            d.known_hosts.insert(host_key(host, port), key);
            Ok(())
        })
    }
}

/// The identity of a recent connection. Host names are case-insensitive.
pub fn recent_id(username: &str, host: &str, port: u16) -> String {
    format!("{}@{}:{}", username, host.to_ascii_lowercase(), port)
}

fn host_key(host: &str, port: u16) -> String {
    format!("{}:{}", host.to_ascii_lowercase(), port)
}

/// A master password must be long enough to be worth having.
pub fn validate_password(password: &str) -> Result<()> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(AppError::msg(format!("Use at least {MIN_PASSWORD_CHARS} characters.")));
    }
    if password.trim().is_empty() {
        return Err(AppError::msg("A password can't be only spaces."));
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(AppError::msg("That password is too long."));
    }
    Ok(())
}

// Files

/// The data folder, readable by this user only.
fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Writes atomically: a temporary file (owner-only), flushed to disk, then renamed
/// over the real one. A crash leaves either the old file or the new one, never half.
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    {
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        if let Ok(dir) = fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    Ok(())
}

/// Reads an old plaintext file. `None` if it's missing or unreadable (an
/// unreadable one stays where it is, so nothing is lost).
fn read_legacy_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Overwrites a file with zeros before deleting it.
fn wipe_and_remove(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        if let Ok(mut file) = fs::OpenOptions::new().write(true).open(path) {
            let zeros = [0u8; 8192];
            let mut left = meta.len();
            while left > 0 {
                let n = left.min(zeros.len() as u64) as usize;
                if file.write_all(&zeros[..n]).is_err() {
                    break;
                }
                left -= n as u64;
            }
            let _ = file.sync_all();
        }
    }
    let _ = fs::remove_file(path);
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::Ordering;
    use std::sync::Arc;

    use super::*;
    use crate::keystore::MemKeyStore;
    use crate::model::SavedTarget;

    /// Cheap key-derivation settings so the tests run quickly.
    const FAST: KdfParams = KdfParams { m: 8, t: 1, p: 1 };
    const PASSWORD: &str = "correct horse battery";

    /// A scratch directory that is removed when dropped.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("santerm-test-{}-{}", std::process::id(), name));
            let _ = fs::remove_dir_all(&dir);
            Self(dir)
        }
        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn open(dir: &TempDir, keys: &Arc<MemKeyStore>) -> Store {
        Store::open_with(dir.0.clone(), Box::new(keys.clone()), FAST)
    }

    fn touch(store: &Store, user: &str, host: &str, port: u16, now: u64) -> Vec<Recent> {
        store.touch_recent(host, port, user, AuthMethod::Password, None, None, now).unwrap()
    }

    fn session(id: &str, host: &str, auth: AuthMethod) -> Session {
        Session {
            id: id.into(),
            name: host.into(),
            host: host.into(),
            port: 22,
            username: "deploy".into(),
            auth,
            private_key_path: None,
            start_dir: None,
            folder: None,
            color: None,
            shell: None,
            split: None,
            palette: None,
            has_password: false,
            has_passphrase: false,
        }
    }

    fn secret(s: &str) -> SecretChange {
        SecretChange::Set(Zeroizing::new(s.to_string()))
    }

    fn disk(dir: &TempDir) -> Vec<u8> {
        fs::read(dir.file(VAULT_FILE)).unwrap()
    }

    fn state(store: &Store) -> VaultState {
        store.info().state
    }

    #[test]
    fn snippets_and_tabs_survive_a_restart_and_stay_encrypted() {
        let dir = TempDir::new("snippets");
        let keys = Arc::new(MemKeyStore::new());
        let snippet = |id: &str, command: &str| Snippet { id: id.into(), name: "Logs".into(), command: command.into(), run: true };
        let tab = SavedTab {
            title: "prod".into(),
            target: SavedTarget {
                profile_id: None,
                shell: None,
                host: "secret-host".into(),
                port: 22,
                username: "deploy".into(),
                auth: AuthMethod::Key,
                private_key_path: None,
                start_dir: None,
            },
            color: None,
            palette: Some("red".into()),
            panes: 2,
            active: true,
        };
        let store = open(&dir, &keys);
        store.save_snippet(snippet("1", "tail -f secret.log")).unwrap();
        store.save_snippet(snippet("2", "uptime")).unwrap();
        assert_eq!(store.save_snippet(snippet("1", "tail secret.log")).unwrap().len(), 2);
        store.remove_snippet("2").unwrap();
        store.set_tabs(vec![tab.clone()]).unwrap();

        let store = open(&dir, &keys);
        assert_eq!(store.snippets(), [snippet("1", "tail secret.log")]);
        assert_eq!(store.tabs(), [tab]);
        let raw = String::from_utf8_lossy(&disk(&dir)).into_owned();
        assert!(!raw.contains("secret"));

        // Nothing changed, so nothing is written.
        let before = disk(&dir);
        store.set_tabs(store.tabs()).unwrap();
        assert_eq!(disk(&dir), before);
    }

    // Recent connections

    #[test]
    fn a_new_connection_is_listed_with_no_secrets() {
        let store = Store::memory();
        let list = touch(&store, "ops", "10.0.0.9", 22, 100);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "ops@10.0.0.9:22");
        assert_eq!((list[0].last_used, list[0].uses), (100, 1));
        // "auth": "password" is the sign-in method, not a secret. What must never
        // appear is a field that could hold one, so pin the exact set of fields.
        let value = serde_json::to_value(&list[0]).unwrap();
        let mut keys: Vec<&str> = value.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            ["auth", "host", "id", "lastUsed", "port", "privateKeyPath", "startDir", "username", "uses"]
        );
    }

    #[test]
    fn reconnecting_refreshes_instead_of_duplicating() {
        let store = Store::memory();
        touch(&store, "ops", "Example.COM", 22, 100);
        touch(&store, "root", "example.com", 22, 150);
        // Same server, different capitalisation of the host: still one entry.
        let list = store
            .touch_recent("EXAMPLE.com", 22, "ops", AuthMethod::Key, Some("/k".into()), Some("/srv".into()), 200)
            .unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "ops@example.com:22");
        assert_eq!(list[0].uses, 2);
        assert_eq!(list[0].auth, AuthMethod::Key, "the latest sign-in method is kept");
        assert_eq!(list[0].private_key_path.as_deref(), Some("/k"));
        assert_eq!(list[0].start_dir.as_deref(), Some("/srv"));
        assert_eq!(list[1].username, "root");
    }

    #[test]
    fn a_different_port_or_user_is_a_different_server() {
        let store = Store::memory();
        touch(&store, "ops", "h", 22, 1);
        touch(&store, "ops", "h", 2222, 2);
        let list = touch(&store, "Ops", "h", 22, 3);
        assert_eq!(list.len(), 3);
    }

    #[test]
    fn newest_first_and_capped() {
        let store = Store::memory();
        for i in 0..(MAX_RECENTS as u64 + 5) {
            touch(&store, "u", &format!("host{i}"), 22, 1000 + i);
        }
        let list = store.recents();
        assert_eq!(list.len(), MAX_RECENTS);
        assert_eq!(list[0].host, format!("host{}", MAX_RECENTS + 4), "newest first");
        assert!(list.iter().all(|r| r.host != "host0"), "the oldest entries are dropped");
    }

    #[test]
    fn remove_and_clear() {
        let store = Store::memory();
        touch(&store, "a", "one", 22, 1);
        touch(&store, "b", "two", 22, 2);
        let list = store.remove_recent("a@one:22").unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "b@two:22");
        assert_eq!(store.remove_recent("nobody@nowhere:1").unwrap().len(), 1, "removing an unknown id is harmless");
        store.clear_recents().unwrap();
        assert!(store.recents().is_empty());
    }

    // The keychain-protected vault

    #[test]
    fn first_run_creates_an_encrypted_vault_and_everything_survives_a_restart() {
        let dir = TempDir::new("restart");
        let keys = Arc::new(MemKeyStore::new());
        {
            let store = open(&dir, &keys);
            assert_eq!(state(&store), VaultState::Ready);
            assert_eq!(store.info().mode, Some(Mode::Keychain));
            touch(&store, "ops", "10.0.0.9", 22, 100);
            touch(&store, "dev", "build.local", 2200, 200);
            store.save_session(session("s1", "db.internal", AuthMethod::Password), secret("hunter2-hunter2"), SecretChange::Keep).unwrap();
            store.trust_host("db.internal", 22, KnownHost { algorithm: "ssh-ed25519".into(), fingerprint: "SHA256:abc".into() }).unwrap();
        }
        let reopened = open(&dir, &keys);
        assert_eq!(state(&reopened), VaultState::Ready);
        let list = reopened.recents();
        assert_eq!(list.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["dev@build.local:2200", "ops@10.0.0.9:22"]);
        assert_eq!(reopened.sessions().len(), 1);
        assert_eq!(reopened.secret("s1", SecretKind::Password).unwrap().as_str(), "hunter2-hunter2");
        assert_eq!(reopened.known_host("DB.internal", 22).unwrap().fingerprint, "SHA256:abc");
    }

    #[test]
    fn nothing_readable_is_written_to_disk() {
        let dir = TempDir::new("plaintext");
        let keys = Arc::new(MemKeyStore::new());
        let store = open(&dir, &keys);
        touch(&store, "deploy", "db.internal.example", 22, 100);
        store.save_session(session("s1", "prod-db.example", AuthMethod::Password), secret("hunter2-hunter2"), SecretChange::Keep).unwrap();
        store.trust_host("prod-db.example", 22, KnownHost { algorithm: "ssh-ed25519".into(), fingerprint: "SHA256:zzzz".into() }).unwrap();

        // The folder holds the vault and nothing else.
        let names: Vec<String> = fs::read_dir(&dir.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, [VAULT_FILE], "no sessions.json / recents.json / temp files left behind");

        let text = String::from_utf8_lossy(&disk(&dir)).to_string();
        for needle in ["db.internal.example", "prod-db", "deploy", "hunter2", "SHA256:zzzz", "ssh-ed25519"] {
            assert!(!text.contains(needle), "the vault file leaks {needle:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn data_files_are_private_to_the_user() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("perms");
        let keys = Arc::new(MemKeyStore::new());
        // Start with a folder that is too open.
        fs::create_dir_all(&dir.0).unwrap();
        fs::set_permissions(&dir.0, fs::Permissions::from_mode(0o755)).unwrap();
        let store = open(&dir, &keys);
        touch(&store, "ops", "h", 22, 1);
        let mode = |p: PathBuf| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(dir.0.clone()), 0o700);
        assert_eq!(mode(dir.file(VAULT_FILE)), 0o600);
    }

    #[test]
    fn a_lost_keychain_key_is_reported_not_papered_over() {
        let dir = TempDir::new("lostkey");
        let keys = Arc::new(MemKeyStore::new());
        {
            let store = open(&dir, &keys);
            touch(&store, "ops", "h", 22, 1);
        }
        let before = disk(&dir);
        keys.clear_key();
        let store = open(&dir, &keys);
        assert_eq!(state(&store), VaultState::Broken);
        assert!(store.info().message.unwrap().contains("keychain"));
        assert!(store.recents().is_empty());
        assert!(store.touch_recent("h", 22, "u", AuthMethod::Key, None, None, 1).is_err(), "can't write while broken");
        assert_eq!(disk(&dir), before, "the unreadable vault is left untouched");
        assert!(!keys.has_key(), "no new key was invented");
    }

    #[test]
    fn resetting_a_broken_vault_keeps_the_old_file() {
        let dir = TempDir::new("reset");
        let keys = Arc::new(MemKeyStore::new());
        {
            let store = open(&dir, &keys);
            touch(&store, "ops", "h", 22, 1);
        }
        let old = disk(&dir);
        keys.clear_key();
        let store = open(&dir, &keys);
        assert!(store.reset().is_ok());
        assert_eq!(state(&store), VaultState::Ready);
        assert!(store.recents().is_empty());
        let kept: Vec<_> = fs::read_dir(&dir.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("vault.json.unreadable-"))
            .collect();
        assert_eq!(kept.len(), 1);
        assert_eq!(fs::read(dir.file(&kept[0])).unwrap(), old);
        assert!(store.reset().is_err(), "a healthy vault can't be reset");
    }

    #[test]
    fn a_tampered_vault_is_never_loaded() {
        let dir = TempDir::new("tamper");
        let keys = Arc::new(MemKeyStore::new());
        {
            let store = open(&dir, &keys);
            touch(&store, "ops", "h", 22, 1);
        }
        let text = String::from_utf8(disk(&dir)).unwrap();
        // Flip one character inside the ciphertext.
        let at = text.rfind("\"ct\"").unwrap() + 8;
        let mut bytes = text.into_bytes();
        bytes[at] = if bytes[at] == b'A' { b'B' } else { b'A' };
        fs::write(dir.file(VAULT_FILE), &bytes).unwrap();
        let store = open(&dir, &keys);
        assert_eq!(state(&store), VaultState::Broken);
        assert!(store.recents().is_empty());

        fs::write(dir.file(VAULT_FILE), b"{ garbage").unwrap();
        assert_eq!(state(&open(&dir, &keys)), VaultState::Broken);
    }

    // The master password

    #[test]
    fn without_a_keychain_the_user_must_choose_a_password_or_skip() {
        let dir = TempDir::new("nokeychain");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        assert_eq!(state(&store), VaultState::Setup);
        assert!(!store.info().keychain_available);
        assert!(store.ensure_usable().is_err());
        assert!(store.touch_recent("h", 22, "u", AuthMethod::Key, None, None, 1).is_err());
        assert!(!dir.file(VAULT_FILE).exists(), "nothing is written before the user chooses");

        assert!(store.set_password("short", None).is_err(), "too short");
        assert!(store.set_password("          ", None).is_err(), "only spaces");
        let info = store.set_password(PASSWORD, None).unwrap();
        assert_eq!((info.state, info.mode), (VaultState::Ready, Some(Mode::Password)));
        touch(&store, "ops", "10.0.0.9", 22, 100);
        assert!(!String::from_utf8_lossy(&disk(&dir)).contains("10.0.0.9"));
    }

    #[test]
    fn the_window_can_open_before_the_keychain_has_answered() {
        let dir = TempDir::new("opening");
        let keys = Arc::new(MemKeyStore::new());
        let store = Store::unopened(dir.0.clone(), Box::new(keys.clone()), FAST);
        assert_eq!(state(&store), VaultState::Opening);
        assert!(store.ensure_usable().is_err());
        assert!(store.touch_recent("h", 22, "u", AuthMethod::Key, None, None, 1).is_err());
        assert!(store.skip_setup().is_err(), "can't skip a choice that hasn't been offered");
        assert!(!dir.file(VAULT_FILE).exists() && !keys.has_key(), "nothing is touched until it opens");
        store.reload();
        assert_eq!(state(&store), VaultState::Ready);
    }

    #[test]
    fn an_unresponsive_keychain_is_explained_on_the_setup_screen() {
        let dir = TempDir::new("setup-reason");
        let keys = Arc::new(MemKeyStore::unavailable());
        let info = open(&dir, &keys).info();
        assert_eq!(info.state, VaultState::Setup);
        assert_eq!(info.message.as_deref(), Some("no keychain"));
    }

    #[test]
    fn a_password_vault_opens_locked_and_needs_the_password() {
        let dir = TempDir::new("locked");
        let keys = Arc::new(MemKeyStore::unavailable());
        {
            let store = open(&dir, &keys);
            store.set_password(PASSWORD, None).unwrap();
            store.save_session(session("s1", "h", AuthMethod::Password), secret("pw-for-server"), SecretChange::Keep).unwrap();
        }
        let store = open(&dir, &keys);
        assert_eq!(state(&store), VaultState::Locked);
        assert!(store.sessions().is_empty(), "nothing is visible while locked");
        assert!(store.secret("s1", SecretKind::Password).is_none());
        assert!(store.known_host("h", 22).is_none());
        assert!(store.ensure_usable().is_err());
        assert!(store.save_session(session("s2", "x", AuthMethod::Agent), SecretChange::Keep, SecretChange::Keep).is_err());

        assert_eq!(store.unlock("not the password").unwrap_err().to_string(), "Wrong password.");
        assert_eq!(state(&store), VaultState::Locked);
        let info = store.unlock(PASSWORD).unwrap();
        assert_eq!(info.state, VaultState::Ready);
        assert_eq!(store.sessions().len(), 1);
        assert_eq!(store.secret("s1", SecretKind::Password).unwrap().as_str(), "pw-for-server");
    }

    #[test]
    fn locking_wipes_the_decrypted_data_from_the_store() {
        let dir = TempDir::new("lock");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        store.set_password(PASSWORD, None).unwrap();
        touch(&store, "ops", "h", 22, 1);
        store.save_session(session("s1", "h", AuthMethod::Password), secret("pw-for-server"), SecretChange::Keep).unwrap();

        assert_eq!(store.lock().unwrap().state, VaultState::Locked);
        assert!(store.recents().is_empty() && store.sessions().is_empty());
        assert!(store.secret("s1", SecretKind::Password).is_none());
        assert!(store.touch_recent("h", 22, "u", AuthMethod::Key, None, None, 1).is_err());
        assert_eq!(store.lock().unwrap().state, VaultState::Locked, "locking twice is fine");
        store.unlock(PASSWORD).unwrap();
        assert_eq!(store.recents().len(), 1);
    }

    #[test]
    fn locking_needs_a_password_to_lock_with() {
        let dir = TempDir::new("lock-nopw");
        let keys = Arc::new(MemKeyStore::new());
        let store = open(&dir, &keys);
        assert!(store.lock().is_err());
        assert_eq!(state(&store), VaultState::Ready);
    }

    #[test]
    fn repeated_wrong_passwords_are_slowed_down() {
        let dir = TempDir::new("throttle");
        let keys = Arc::new(MemKeyStore::unavailable());
        {
            let store = open(&dir, &keys);
            store.set_password(PASSWORD, None).unwrap();
        }
        let store = open(&dir, &keys);
        for _ in 0..3 {
            assert_eq!(store.unlock("nope nope nope").unwrap_err().to_string(), "Wrong password.");
        }
        // Even the right password is refused while the delay runs.
        let err = store.unlock(PASSWORD).unwrap_err().to_string();
        assert!(err.starts_with("Too many wrong passwords"), "{err}");
        assert_eq!(state(&store), VaultState::Locked);
        // Once it has passed, the right password works and resets the counter.
        store.inner.lock().unwrap().blocked_until = Some(Instant::now());
        assert!(store.unlock(PASSWORD).is_ok());
        assert_eq!(store.inner.lock().unwrap().failed_unlocks, 0);
    }

    #[test]
    fn moving_from_the_keychain_to_a_password_takes_the_key_out_of_the_keychain() {
        let dir = TempDir::new("upgrade");
        let keys = Arc::new(MemKeyStore::new());
        let store = open(&dir, &keys);
        touch(&store, "ops", "h", 22, 1);
        store.save_session(session("s1", "h", AuthMethod::Password), secret("pw-for-server"), SecretChange::Keep).unwrap();
        assert!(keys.has_key());
        let before = disk(&dir);

        store.set_password(PASSWORD, None).unwrap();
        assert!(!keys.has_key(), "the old key is gone from the keychain");
        assert_ne!(disk(&dir), before);
        assert_eq!(store.recents().len(), 1, "nothing was lost");

        let reopened = open(&dir, &keys);
        assert_eq!(state(&reopened), VaultState::Locked);
        reopened.unlock(PASSWORD).unwrap();
        assert_eq!(reopened.secret("s1", SecretKind::Password).unwrap().as_str(), "pw-for-server");
    }

    #[test]
    fn changing_the_password_needs_the_old_one_and_retires_it() {
        let dir = TempDir::new("change");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        store.set_password(PASSWORD, None).unwrap();
        touch(&store, "ops", "h", 22, 1);

        assert!(store.set_password("another long password", None).is_err(), "must give the current password");
        assert!(store.set_password("another long password", Some("wrong")).is_err());
        store.set_password("another long password", Some(PASSWORD)).unwrap();
        assert_eq!(store.recents().len(), 1);

        let reopened = open(&dir, &keys);
        assert!(reopened.unlock(PASSWORD).is_err(), "the old password no longer works");
        reopened.unlock("another long password").unwrap();
        assert_eq!(reopened.recents().len(), 1);
    }

    #[test]
    fn removing_the_password_hands_the_key_back_to_the_keychain() {
        let dir = TempDir::new("remove");
        let keys = Arc::new(MemKeyStore::new());
        let store = open(&dir, &keys);
        store.set_password(PASSWORD, None).unwrap();
        touch(&store, "ops", "h", 22, 1);
        assert!(store.info().keychain_available);

        assert!(store.remove_password("wrong password").is_err());
        assert_eq!(store.info().mode, Some(Mode::Password));
        let info = store.remove_password(PASSWORD).unwrap();
        assert_eq!((info.state, info.mode), (VaultState::Ready, Some(Mode::Keychain)));
        assert!(keys.has_key());

        let reopened = open(&dir, &keys);
        assert_eq!(state(&reopened), VaultState::Ready, "opens without a password again");
        assert_eq!(reopened.recents().len(), 1);
        assert!(!String::from_utf8_lossy(&disk(&dir)).contains("\"h\""));
    }

    #[test]
    fn the_password_cannot_be_removed_without_a_working_keychain() {
        let dir = TempDir::new("remove-nokeychain");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        store.set_password(PASSWORD, None).unwrap();
        let before = disk(&dir);
        assert!(store.remove_password(PASSWORD).is_err());
        assert_eq!(store.info().mode, Some(Mode::Password), "still protected");
        assert_eq!(disk(&dir), before);
    }

    #[test]
    fn continuing_without_saving_writes_nothing() {
        let dir = TempDir::new("memory");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        assert_eq!(store.skip_setup().unwrap().state, VaultState::Memory);
        assert!(store.ensure_usable().is_ok());
        touch(&store, "ops", "h", 22, 1);
        store.save_session(session("s1", "h", AuthMethod::Password), secret("pw"), SecretChange::Keep).unwrap();
        assert_eq!(store.recents().len(), 1, "usable for this run");
        assert!(!dir.file(VAULT_FILE).exists());
        assert!(fs::read_dir(&dir.0).unwrap().next().is_none(), "the folder stays empty");
        assert_eq!(state(&open(&dir, &keys)), VaultState::Setup, "asked again next time");
    }

    #[test]
    fn a_password_can_be_set_later_and_keeps_this_runs_data() {
        let dir = TempDir::new("memory-upgrade");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        store.skip_setup().unwrap();
        touch(&store, "ops", "h", 22, 1);
        store.set_password(PASSWORD, None).unwrap();
        let reopened = open(&dir, &keys);
        reopened.unlock(PASSWORD).unwrap();
        assert_eq!(reopened.recents().len(), 1);
    }

    #[test]
    fn a_keychain_that_starts_later_is_reported_as_available() {
        let dir = TempDir::new("retry-flag");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        assert!(!store.set_password("a long enough password", None).unwrap().keychain_available);
        store.lock().unwrap();
        // The keychain comes up. Reopening the app sees it, not a stale "no".
        keys.broken.store(false, Ordering::SeqCst);
        let again = open(&dir, &keys);
        again.unlock("a long enough password").unwrap();
        assert!(again.info().keychain_available);
    }

    #[test]
    fn retrying_picks_up_a_keychain_that_has_since_started() {
        let dir = TempDir::new("retry");
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        assert_eq!(state(&store), VaultState::Setup);
        keys.broken.store(false, Ordering::SeqCst);
        assert_eq!(store.retry().state, VaultState::Ready);
        assert_eq!(store.info().mode, Some(Mode::Keychain));
        // The earlier "no keychain" must not stick: adding a password still allows going back.
        let info = store.set_password(PASSWORD, None).unwrap();
        assert_eq!(info.mode, Some(Mode::Password));
        assert!(info.keychain_available);
    }

    // Secrets

    #[test]
    fn saved_passwords_follow_the_sign_in_method() {
        let store = Store::memory();
        let s = store.save_session(session("s1", "h", AuthMethod::Password), secret("pw1"), SecretChange::Keep).unwrap();
        assert!(s.has_password && !s.has_passphrase);
        assert_eq!(store.secret("s1", SecretKind::Password).unwrap().as_str(), "pw1");

        // Keeping leaves it; clearing removes it.
        let s = store.save_session(session("s1", "h", AuthMethod::Password), SecretChange::Keep, SecretChange::Keep).unwrap();
        assert!(s.has_password);
        let s = store.save_session(session("s1", "h", AuthMethod::Password), SecretChange::Clear, SecretChange::Keep).unwrap();
        assert!(!s.has_password && store.secret("s1", SecretKind::Password).is_none());

        // Switching to a key drops the password that was saved for the old method.
        store.save_session(session("s2", "h", AuthMethod::Password), secret("pw2"), SecretChange::Keep).unwrap();
        let s = store.save_session(session("s2", "h", AuthMethod::Key), SecretChange::Keep, secret("phrase")).unwrap();
        assert!(!s.has_password && s.has_passphrase);
        assert!(store.secret("s2", SecretKind::Password).is_none());
        assert_eq!(store.secret("s2", SecretKind::Passphrase).unwrap().as_str(), "phrase");

        store.remove_session("s2").unwrap();
        assert!(store.secret("s2", SecretKind::Passphrase).is_none(), "deleting a session deletes its secrets");
        assert!(store.session("s2").is_none());
    }

    #[test]
    fn remembering_a_typed_password_updates_the_session() {
        let store = Store::memory();
        store.save_session(session("s1", "h", AuthMethod::Password), SecretChange::Keep, SecretChange::Keep).unwrap();
        store.remember_secrets("s1", AuthMethod::Password, Some("typed"), None).unwrap();
        assert!(store.session("s1").unwrap().has_password);
        assert_eq!(store.secret("s1", SecretKind::Password).unwrap().as_str(), "typed");
        // A session that no longer exists is ignored rather than invented.
        store.remember_secrets("gone", AuthMethod::Password, Some("x"), None).unwrap();
        assert!(store.secret("gone", SecretKind::Password).is_none());
        // Empty input changes nothing.
        store.remember_secrets("s1", AuthMethod::Password, Some(""), None).unwrap();
        assert_eq!(store.secret("s1", SecretKind::Password).unwrap().as_str(), "typed");
    }

    #[test]
    fn a_failed_write_changes_nothing() {
        let dir = TempDir::new("failed-write");
        let keys = Arc::new(MemKeyStore::new());
        let store = open(&dir, &keys);
        touch(&store, "ops", "h", 22, 1);
        // Make the temporary file impossible to create.
        fs::create_dir(dir.file("vault.json.tmp")).unwrap();
        assert!(store.touch_recent("h2", 22, "u", AuthMethod::Key, None, None, 2).is_err());
        assert_eq!(store.recents().len(), 1, "memory still matches the disk");
        fs::remove_dir(dir.file("vault.json.tmp")).unwrap();
        assert_eq!(open(&dir, &keys).recents().len(), 1);
    }

    // Importing the old plaintext files

    fn write_legacy(dir: &TempDir) {
        fs::create_dir_all(&dir.0).unwrap();
        fs::write(
            dir.file("sessions.json"),
            r#"[{"id":"s1","name":"prod","host":"prod.example.com","port":22,"username":"deploy","auth":"password","hasPassword":true},
                {"id":"s2","name":"vm","host":"vm.local","port":22,"username":"me","auth":"key","hasPassphrase":true},
                {"id":"s3","name":"lost","host":"lost.local","port":22,"username":"me","auth":"password","hasPassword":true}]"#,
        )
        .unwrap();
        fs::write(
            dir.file("recents.json"),
            r#"[{"id":"ops@10.0.0.9:22","host":"10.0.0.9","port":22,"username":"ops","auth":"agent","lastUsed":5,"uses":2}]"#,
        )
        .unwrap();
        fs::write(
            dir.file("known_hosts.json"),
            r#"{"prod.example.com:22":{"algorithm":"ssh-ed25519","fingerprint":"SHA256:old"}}"#,
        )
        .unwrap();
        fs::write(dir.file("recents.json.tmp"), b"leftover").unwrap();
    }

    #[test]
    fn old_plaintext_data_and_keychain_passwords_move_into_the_vault() {
        let dir = TempDir::new("migrate");
        write_legacy(&dir);
        let keys = Arc::new(MemKeyStore::new());
        keys.put_legacy("s1", SecretKind::Password, "prod-password");
        keys.put_legacy("s2", SecretKind::Passphrase, "key-passphrase");
        // s3 claims a saved password that the keychain no longer has.

        let store = open(&dir, &keys);
        assert_eq!(state(&store), VaultState::Ready);
        assert_eq!(store.sessions().len(), 3);
        assert_eq!(store.secret("s1", SecretKind::Password).unwrap().as_str(), "prod-password");
        assert_eq!(store.secret("s2", SecretKind::Passphrase).unwrap().as_str(), "key-passphrase");
        assert!(store.session("s1").unwrap().has_password);
        assert!(!store.session("s3").unwrap().has_password, "a password that can't be found isn't claimed");
        assert_eq!(store.recents()[0].id, "ops@10.0.0.9:22");
        assert_eq!(store.known_host("prod.example.com", 22).unwrap().fingerprint, "SHA256:old");

        // The plaintext is gone, from disk and from the keychain.
        let names: Vec<String> = fs::read_dir(&dir.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, [VAULT_FILE]);
        assert_eq!(keys.legacy_count(), 0);
        assert!(!String::from_utf8_lossy(&disk(&dir)).contains("prod.example.com"));
    }

    #[test]
    fn unreadable_old_files_are_kept_not_destroyed() {
        let dir = TempDir::new("migrate-bad");
        fs::create_dir_all(&dir.0).unwrap();
        fs::write(dir.file("sessions.json"), b"{ not json").unwrap();
        fs::write(
            dir.file("recents.json"),
            r#"[{"id":"a@b:22","host":"b","port":22,"username":"a","auth":"key","lastUsed":1,"uses":1}]"#,
        )
        .unwrap();
        let keys = Arc::new(MemKeyStore::new());
        let store = open(&dir, &keys);
        assert_eq!(store.recents().len(), 1);
        assert!(!dir.file("recents.json").exists(), "the good file was imported and wiped");
        assert_eq!(fs::read(dir.file("sessions.json")).unwrap(), b"{ not json", "the bad one is untouched");
    }

    #[test]
    fn old_data_waits_for_a_password_when_there_is_no_keychain() {
        let dir = TempDir::new("migrate-later");
        write_legacy(&dir);
        let keys = Arc::new(MemKeyStore::unavailable());
        let store = open(&dir, &keys);
        assert_eq!(state(&store), VaultState::Setup);
        assert!(dir.file("sessions.json").exists(), "nothing is deleted before there is somewhere safe for it");
        assert!(store.sessions().is_empty());

        store.set_password(PASSWORD, None).unwrap();
        assert_eq!(store.sessions().len(), 3);
        assert!(!dir.file("sessions.json").exists() && !dir.file("known_hosts.json").exists());
        let reopened = open(&dir, &keys);
        reopened.unlock(PASSWORD).unwrap();
        assert_eq!(reopened.recents().len(), 1);
    }

    #[test]
    fn password_rules() {
        assert!(validate_password("short").is_err());
        assert!(validate_password("123456789").is_err());
        assert!(validate_password("1234567890").is_ok());
        assert!(validate_password("          ").is_err());
        assert!(validate_password("пароль-пароль").is_ok(), "length counts characters, not bytes");
        assert!(validate_password(&"x".repeat(2000)).is_err());
    }
}
