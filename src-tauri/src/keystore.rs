//! Where the vault's data key lives in keychain mode: the OS credential store
//! (Keychain, Credential Manager or Secret Service). Also reads the passwords
//! older versions saved one by one, so they can be moved into the vault.

use std::sync::{mpsc, Mutex};
use std::time::Duration;

use zeroize::Zeroizing;

use crate::model::SecretKind;
use crate::vault::{self, Key};

/// The OS keychain, or a stand-in for tests.
pub trait KeyStore: Send + Sync {
    /// `Ok(None)`: the keychain works but holds no key. `Err`: it can't be used.
    fn get(&self) -> Result<Option<Key>, String>;
    fn set(&self, key: &Key) -> Result<(), String>;
    fn delete(&self);

    /// A password saved by an older SanTerm, one keychain item per session.
    fn legacy_secret(&self, profile_id: &str, kind: SecretKind) -> Option<Zeroizing<String>>;
    fn legacy_delete(&self, profile_id: &str, kind: SecretKind);
}

const SERVICE: &str = "SanTerm";
const ACCOUNT: &str = "vault-key";

/// How long to wait for the keychain. A locked one can wait forever for a prompt.
const KEYCHAIN_TIMEOUT: Duration = Duration::from_secs(15);

type Job = Box<dyn FnOnce() + Send>;

/// The operating system's keychain.
///
/// Its calls can block, so they run in order on one worker thread and the caller
/// gives up after a timeout. Running in order means a late call can't overwrite a newer one.
pub struct OsKeyStore {
    timeout: Duration,
    jobs: Mutex<Option<mpsc::Sender<Job>>>,
}

impl OsKeyStore {
    pub fn new() -> Self {
        Self::with_timeout(KEYCHAIN_TIMEOUT)
    }

    fn with_timeout(timeout: Duration) -> Self {
        Self { timeout, jobs: Mutex::new(None) }
    }

    /// Runs `work` on the keychain thread and waits for it, up to the timeout.
    fn call<T: Send + 'static>(&self, work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
        let (reply, answer) = mpsc::channel();
        let job: Job = Box::new(move || {
            let _ = reply.send(work());
        });
        {
            let mut slot = self.jobs.lock().unwrap();
            let sender = slot.get_or_insert_with(|| {
                let (tx, rx) = mpsc::channel::<Job>();
                std::thread::spawn(move || {
                    for job in rx {
                        job();
                    }
                });
                tx
            });
            sender.send(job).map_err(|_| "the keychain helper stopped".to_string())?;
        }
        answer
            .recv_timeout(self.timeout)
            .map_err(|_| "the system keychain didn't respond; it may be locked".to_string())
    }
}

fn entry(account: &str) -> keyring::Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, account)
}

fn legacy_account(profile_id: &str, kind: SecretKind) -> String {
    let suffix = match kind {
        SecretKind::Password => "password",
        SecretKind::Passphrase => "passphrase",
    };
    format!("{profile_id}:{suffix}")
}

impl KeyStore for OsKeyStore {
    fn get(&self) -> Result<Option<Key>, String> {
        self.call(|| match entry(ACCOUNT).and_then(|e| e.get_password()) {
            Ok(text) => {
                let text = Zeroizing::new(text);
                vault::decode_key(&text).map(Some).ok_or_else(|| "the stored key is malformed".to_string())
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        })?
    }

    fn set(&self, key: &Key) -> Result<(), String> {
        let text = vault::encode_key(key);
        self.call(move || {
            entry(ACCOUNT)
                .and_then(|e| e.set_password(&text))
                .map_err(|e| e.to_string())
        })?
    }

    fn delete(&self) {
        let _ = self.call(|| {
            if let Ok(e) = entry(ACCOUNT) {
                let _ = e.delete_credential();
            }
        });
    }

    fn legacy_secret(&self, profile_id: &str, kind: SecretKind) -> Option<Zeroizing<String>> {
        let account = legacy_account(profile_id, kind);
        self.call(move || entry(&account).ok()?.get_password().ok().map(Zeroizing::new))
            .ok()
            .flatten()
    }

    fn legacy_delete(&self, profile_id: &str, kind: SecretKind) {
        let account = legacy_account(profile_id, kind);
        let _ = self.call(move || {
            if let Ok(e) = entry(&account) {
                let _ = e.delete_credential();
            }
        });
    }
}

#[cfg(test)]
mod worker_tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::OsKeyStore;

    #[test]
    fn a_call_that_never_returns_in_time_gives_up_instead_of_hanging() {
        let keys = OsKeyStore::with_timeout(Duration::from_millis(60));
        let started = std::time::Instant::now();
        let result = keys.call(|| std::thread::sleep(Duration::from_millis(400)));
        assert!(result.unwrap_err().contains("didn't respond"));
        assert!(started.elapsed() < Duration::from_millis(300), "returned promptly");
    }

    #[test]
    fn a_late_call_can_never_land_after_a_newer_one() {
        let order = Arc::new(Mutex::new(Vec::new()));
        let keys = OsKeyStore::with_timeout(Duration::from_millis(50));

        let o = order.clone();
        let first = keys.call(move || {
            std::thread::sleep(Duration::from_millis(200));
            o.lock().unwrap().push(1);
        });
        assert!(first.is_err(), "the first call timed out");

        // The second waits its turn behind the first, so it runs after it, not before.
        let slow = OsKeyStore { timeout: Duration::from_secs(2), jobs: Mutex::new(keys.jobs.lock().unwrap().take()) };
        let o = order.clone();
        slow.call(move || o.lock().unwrap().push(2)).unwrap();
        assert_eq!(*order.lock().unwrap(), [1, 2]);
    }

    /// Run by hand on a machine whose keychain is locked or missing:
    /// `cargo test real_keychain -- --ignored --nocapture`. Must return, never hang.
    #[test]
    #[ignore]
    fn real_keychain_answers_or_times_out() {
        use crate::keystore::KeyStore;
        let started = std::time::Instant::now();
        let got = OsKeyStore::new().get();
        println!("keychain get -> {:?} after {:?}", got.as_ref().map(|k| k.is_some()), started.elapsed());
        assert!(started.elapsed() < Duration::from_secs(20));

        // Writing is what a locked keychain blocks on. Uses a throwaway entry, not SanTerm's own.
        let started = std::time::Instant::now();
        let wrote = OsKeyStore::new().call(|| {
            let e = keyring::Entry::new("SanTerm-selftest", "throwaway")?;
            let r = e.set_password("x");
            let _ = e.delete_credential();
            r
        });
        println!("keychain set -> {:?} after {:?}", wrote.map(|r| r.map_err(|e| e.to_string())), started.elapsed());
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    fn calls_return_their_value() {
        let keys = OsKeyStore::with_timeout(Duration::from_secs(2));
        assert_eq!(keys.call(|| 21 * 2).unwrap(), 42);
    }
}

/// An in-memory keychain for tests.
#[cfg(test)]
pub struct MemKeyStore {
    key: std::sync::Mutex<Option<Vec<u8>>>,
    /// When set, every call fails like a missing or locked keychain would.
    pub broken: std::sync::atomic::AtomicBool,
    legacy: std::sync::Mutex<std::collections::HashMap<String, String>>,
}

#[cfg(test)]
impl MemKeyStore {
    pub fn new() -> Self {
        Self {
            key: Default::default(),
            broken: Default::default(),
            legacy: Default::default(),
        }
    }

    /// A keychain that doesn't work at all (no Secret Service running, say).
    pub fn unavailable() -> Self {
        let store = Self::new();
        store.broken.store(true, std::sync::atomic::Ordering::SeqCst);
        store
    }

    pub fn has_key(&self) -> bool {
        self.key.lock().unwrap().is_some()
    }

    pub fn clear_key(&self) {
        *self.key.lock().unwrap() = None;
    }

    pub fn put_legacy(&self, profile_id: &str, kind: SecretKind, value: &str) {
        self.legacy.lock().unwrap().insert(legacy_account(profile_id, kind), value.to_string());
    }

    pub fn legacy_count(&self) -> usize {
        self.legacy.lock().unwrap().len()
    }

    fn down(&self) -> bool {
        self.broken.load(std::sync::atomic::Ordering::SeqCst)
    }
}

#[cfg(test)]
impl KeyStore for std::sync::Arc<MemKeyStore> {
    fn get(&self) -> Result<Option<Key>, String> {
        if self.down() {
            return Err("no keychain".into());
        }
        Ok(self.key.lock().unwrap().as_ref().map(|k| Zeroizing::new(k.as_slice().try_into().unwrap())))
    }

    fn set(&self, key: &Key) -> Result<(), String> {
        if self.down() {
            return Err("no keychain".into());
        }
        *self.key.lock().unwrap() = Some(key.to_vec());
        Ok(())
    }

    fn delete(&self) {
        *self.key.lock().unwrap() = None;
    }

    fn legacy_secret(&self, profile_id: &str, kind: SecretKind) -> Option<Zeroizing<String>> {
        self.legacy.lock().unwrap().get(&legacy_account(profile_id, kind)).cloned().map(Zeroizing::new)
    }

    fn legacy_delete(&self, profile_id: &str, kind: SecretKind) {
        self.legacy.lock().unwrap().remove(&legacy_account(profile_id, kind));
    }
}
