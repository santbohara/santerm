use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use tokio::sync::oneshot;

use crate::model::{HostKeyPrompt, TransferEvent};
use crate::store::Store;
use crate::terminal::Conn;

/// How the backend talks to the UI and the OS. The app implements this over
/// Tauri; tests implement it directly, so the SSH code needs no window.
pub trait Events: Send + Sync + 'static {
    /// Asks the user to trust a host key. Returns false if no prompt could be shown.
    fn host_key_prompt(&self, prompt: &HostKeyPrompt) -> bool;
    fn transfer(&self, event: &TransferEvent);
    fn home_dir(&self) -> Option<PathBuf>;
}

/// Everything the commands share. Managed by Tauri as `Arc<AppState>` so
/// background tasks (the SSH handler, shell loop, transfers) can hold it too.
pub struct AppState {
    pub store: Store,
    /// Live connections by the UI's connection id.
    pub conns: Mutex<HashMap<String, Arc<Conn>>>,
    /// Host-key prompts waiting for the user's answer.
    pub pending_hostkeys: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    /// Cancel flags of running transfers.
    pub transfers: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

pub type Shared = Arc<AppState>;

impl AppState {
    pub fn new(store: Store) -> Self {
        Self {
            store,
            conns: Mutex::new(HashMap::new()),
            pending_hostkeys: Mutex::new(HashMap::new()),
            transfers: Mutex::new(HashMap::new()),
        }
    }

    pub fn conn(&self, id: &str) -> crate::error::Result<Arc<Conn>> {
        self.conns
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or(crate::error::AppError::NotConnected)
    }
}
