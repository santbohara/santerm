use serde::{Serialize, Serializer};

/// Error type returned from every Tauri command. It serializes to a plain
/// human-readable string, which is what the UI shows.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Msg(String),
    #[error("This session is not connected. Reconnect it and try again.")]
    NotConnected,
    #[error("Cancelled")]
    Cancelled,
}

impl AppError {
    pub fn msg(s: impl Into<String>) -> Self {
        AppError::Msg(s.into())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Msg(e.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::Msg(e.to_string())
    }
}

impl From<russh::Error> for AppError {
    fn from(e: russh::Error) -> Self {
        AppError::Msg(e.to_string())
    }
}

impl From<russh_sftp::client::error::Error> for AppError {
    fn from(e: russh_sftp::client::error::Error) -> Self {
        AppError::Msg(sftp_message(&e))
    }
}

/// Turns SFTP errors into something a person can act on.
fn sftp_message(e: &russh_sftp::client::error::Error) -> String {
    let raw = e.to_string();
    let lower = raw.to_lowercase();
    if lower.contains("no such file") {
        "That file or folder no longer exists on the server.".into()
    } else if lower.contains("permission denied") {
        "Permission denied on the server.".into()
    } else {
        raw
    }
}

pub type Result<T> = std::result::Result<T, AppError>;
