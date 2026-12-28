//! Passwords in the operating system's keychain, each under a service and an
//! account name: Keychain on macOS, Credential Manager on Windows, and Secret
//! Service (GNOME Keyring, KWallet) on Linux.

pub use os::{delete, get, set};

#[cfg(not(target_os = "linux"))]
mod os {
    use keyring::{Entry, Error};
    use zeroize::Zeroizing;

    /// `Ok(None)`: the keychain works but has no such password.
    pub fn get(service: &str, account: &str) -> Result<Option<Zeroizing<String>>, String> {
        match Entry::new(service, account).and_then(|e| e.get_password()) {
            Ok(password) => Ok(Some(Zeroizing::new(password))),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(service: &str, account: &str, password: &str) -> Result<(), String> {
        Entry::new(service, account).and_then(|e| e.set_password(password)).map_err(|e| e.to_string())
    }

    pub fn delete(service: &str, account: &str) -> Result<(), String> {
        Entry::new(service, account).and_then(|e| e.delete_credential()).map_err(|e| e.to_string())
    }
}

/// Versions up to 0.4.0 used the `keyring` crate here too. It brings `zbus` into
/// Cargo.lock, so this talks to Secret Service through the library `keyring` used.
/// Items are found, named and encrypted in transit as `keyring` 3 did, or the
/// vault keys those versions stored would be lost.
#[cfg(target_os = "linux")]
mod os {
    use std::collections::HashMap;

    use dbus_secret_service::{EncryptionType, Error, Item, SecretService};
    use zeroize::Zeroizing;

    const TEXT: &str = "text/plain";

    fn connect() -> Result<SecretService, String> {
        SecretService::connect(EncryptionType::Dh).map_err(text)
    }

    fn text(e: Error) -> String {
        e.to_string()
    }

    /// The item for an account, unlocked, which may ask the user.
    fn find<'a>(keychain: &'a SecretService, service: &str, account: &str) -> Result<Option<Item<'a>>, String> {
        let mut wanted = HashMap::from([("service", service), ("username", account), ("target", "default")]);
        let found = keychain.search_items(wanted.clone()).map_err(text)?;
        for item in &found.locked {
            item.unlock().map_err(text)?;
        }
        let mut items: Vec<Item> = found.unlocked.into_iter().chain(found.locked).collect();
        if items.is_empty() {
            // Early versions of `keyring` stored items without a target.
            wanted.remove("target");
            let collection = keychain.get_default_collection().map_err(text)?;
            let found = collection.search_items(wanted).map_err(text)?;
            items = found.iter().map(|i| Item::new(keychain, i.path.clone())).collect();
        }
        if items.len() > 1 {
            return Err(format!("the keychain has {} entries for {account}@{service}", items.len()));
        }
        Ok(items.pop())
    }

    /// `Ok(None)`: the keychain works but has no such password.
    pub fn get(service: &str, account: &str) -> Result<Option<Zeroizing<String>>, String> {
        let keychain = connect()?;
        let Some(item) = find(&keychain, service, account)? else { return Ok(None) };
        let secret = Zeroizing::new(item.get_secret().map_err(text)?);
        let password = std::str::from_utf8(&secret).map_err(|_| "the stored password isn't text".to_string())?;
        Ok(Some(Zeroizing::new(password.to_string())))
    }

    pub fn set(service: &str, account: &str, password: &str) -> Result<(), String> {
        let keychain = connect()?;
        if let Some(item) = find(&keychain, service, account)? {
            return item.set_secret(password.as_bytes(), TEXT).map_err(text);
        }
        let collection = keychain.get_default_collection().map_err(text)?;
        collection.ensure_unlocked().map_err(text)?;
        let attributes = HashMap::from([
            ("service", service),
            ("username", account),
            ("target", "default"),
            ("application", "rust-keyring"),
        ]);
        let label = format!("{account}@{service}");
        collection.create_item(&label, attributes, password.as_bytes(), true, TEXT).map_err(text)?;
        Ok(())
    }

    pub fn delete(service: &str, account: &str) -> Result<(), String> {
        let keychain = connect()?;
        match find(&keychain, service, account)? {
            Some(item) => item.delete().map_err(text),
            None => Ok(()),
        }
    }
}
