mod commands;
#[cfg(test)]
mod e2e_tests;
mod error;
mod keychain;
mod keystore;
mod local;
mod localfs;
mod model;
mod sftp;
mod ssh;
mod sshconfig;
mod state;
mod store;
mod terminal;
mod transfer;
mod vault;

use std::sync::Arc;
use std::time::Duration;

use tauri::Manager;

use crate::state::AppState;
use crate::store::Store;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            // Open the vault in the background; the keychain can be slow.
            let store = Store::unopened(
                app.path().app_data_dir()?,
                Box::new(keystore::OsKeyStore::new()),
                vault::KdfParams::STRONG,
            );
            let state = Arc::new(AppState::new(store));
            app.manage(state.clone());
            std::thread::spawn(move || state.store.reload());

            // The UI shows the window once it is drawn. If it never gets that far,
            // show it anyway rather than leaving an invisible app running.
            if let Some(window) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(3));
                    let _ = window.show();
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::sessions_list,
            commands::session_save,
            commands::session_delete,
            commands::ssh_config_hosts,
            commands::snippets_list,
            commands::snippet_save,
            commands::snippet_delete,
            commands::tabs_list,
            commands::tabs_save,
            commands::recents_list,
            commands::recent_add,
            commands::recent_remove,
            commands::recents_clear,
            commands::vault_status,
            commands::vault_unlock,
            commands::vault_lock,
            commands::vault_set_password,
            commands::vault_remove_password,
            commands::vault_skip,
            commands::vault_retry,
            commands::vault_reset,
            commands::ssh_connect,
            commands::ssh_open_shell,
            commands::local_shells,
            commands::local_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            commands::terminal_folder,
            commands::terminal_busy,
            commands::text_save,
            commands::link_open,
            commands::hostkey_respond,
            commands::sftp_home,
            commands::sftp_list,
            commands::sftp_mkdir,
            commands::sftp_rename,
            commands::sftp_remove,
            commands::sftp_download,
            commands::sftp_upload,
            commands::transfer_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("SanTerm failed to start");
}
