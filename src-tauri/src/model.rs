//! Data types shared with the UI. Keep in sync with `src/lib/types.ts`.

use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuthMethod {
    Password,
    Key,
    Agent,
}

/// A saved session. This is both the stored and the UI representation; saved
/// passwords are kept apart in the encrypted vault and only their presence is
/// recorded here.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub start_dir: Option<String>,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    /// Set for a terminal on this computer: the shell to start. Such a session
    /// has no host, port or username.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    /// Panes the session opens in (2, 4, 6 or 8); unset means one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split: Option<u8>,
    /// Terminal colours for this session; unset uses the ones in Settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<String>,
    #[serde(default)]
    pub has_password: bool,
    #[serde(default)]
    pub has_passphrase: bool,
}

/// A server connected to before without being saved as a session. It records
/// where to connect and how to sign in, never a password or passphrase.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Recent {
    /// `user@host:port`, with the host lower-cased. One entry per id.
    pub id: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub start_dir: Option<String>,
    /// Unix seconds of the last successful connection.
    pub last_used: u64,
    #[serde(default)]
    pub uses: u32,
}

/// A command kept to send to a terminal with one click.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub command: String,
    /// Press Enter after it.
    pub run: bool,
}

/// A tab to open again at the next start. Never holds a secret.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedTab {
    pub title: String,
    pub target: SavedTarget,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<String>,
    pub panes: u8,
    /// The tab that was on screen.
    pub active: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedTarget {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_key_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_dir: Option<String>,
}

/// Secrets: `None` keeps the stored value, `Some("")` clears it. Wiped from
/// memory when dropped, and never printed.
#[derive(Deserialize, Clone, Default, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
pub struct SessionSecrets {
    pub password: Option<String>,
    pub passphrase: Option<String>,
}

impl std::fmt::Debug for SessionSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let show = |s: &Option<String>| if s.is_some() { "[redacted]" } else { "none" };
        f.debug_struct("SessionSecrets")
            .field("password", &show(&self.password))
            .field("passphrase", &show(&self.passphrase))
            .finish()
    }
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SessionInput {
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    pub private_key_path: Option<String>,
    pub start_dir: Option<String>,
    pub folder: Option<String>,
    pub color: Option<String>,
    #[serde(default)]
    pub shell: Option<String>,
    #[serde(default)]
    pub split: Option<u8>,
    #[serde(default)]
    pub palette: Option<String>,
    pub secrets: Option<SessionSecrets>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConnectTarget {
    pub profile_id: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    pub private_key_path: Option<String>,
    pub start_dir: Option<String>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    pub conn_id: String,
    pub target: ConnectTarget,
    pub secrets: Option<SessionSecrets>,
    #[serde(default)]
    pub remember: bool,
    pub cols: u32,
    pub rows: u32,
}

#[derive(Serialize, Clone, Copy, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum FailCode {
    SecretRequired,
    HostKeyRejected,
    AuthFailed,
    Failed,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SecretKind {
    Password,
    Passphrase,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<FailCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret: Option<SecretKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl ConnectResult {
    pub fn success(banner: Option<String>) -> Self {
        Self { ok: true, banner, code: None, secret: None, message: None }
    }

    pub fn fail(code: FailCode, message: impl Into<String>) -> Self {
        Self { ok: false, banner: None, code: Some(code), secret: None, message: Some(message.into()) }
    }

    pub fn need_secret(kind: SecretKind, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            banner: None,
            code: Some(FailCode::SecretRequired),
            secret: Some(kind),
            message: Some(message.into()),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyPrompt {
    pub request_id: String,
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_from: Option<String>,
}

/// A host key the user chose to trust.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct KnownHost {
    pub algorithm: String,
    pub fingerprint: String,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Dir,
    File,
    Link,
    Other,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub is_dir: bool,
    /// Marked hidden by Windows. Elsewhere a leading dot says so.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<u32>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub entries: Vec<FileEntry>,
}

#[derive(Serialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum TransferDirection {
    Upload,
    Download,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TransferState {
    Running,
    Done,
    Error,
    Cancelled,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferEvent {
    pub id: String,
    pub conn_id: String,
    pub direction: TransferDirection,
    pub name: String,
    pub bytes: u64,
    pub total: u64,
    pub state: TransferState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// The encrypted vault

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum VaultState {
    /// Still looking for the key (the system keychain can be slow to answer).
    Opening,
    /// Open: sessions and passwords are available.
    Ready,
    /// Protected by a master password that hasn't been entered yet.
    Locked,
    /// First run on a machine without a usable keychain: needs a master password.
    Setup,
    /// The user chose not to save anything: nothing is written to disk.
    Memory,
    /// The saved data exists but can't be opened.
    Broken,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub state: VaultState,
    /// How the data key is protected, once a vault exists.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<crate::vault::Mode>,
    /// Whether the system keychain can be used (to protect the key, or to go back to it).
    pub keychain_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}
