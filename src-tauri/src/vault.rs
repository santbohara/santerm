//! The encrypted container for everything SanTerm saves.
//!
//! One JSON file:
//!
//! ```text
//! { "v": 1,
//!   "mode": "keychain" | "password",
//!   "kdf":  { "alg": "argon2id", "m": KiB, "t": passes, "p": lanes, "salt": b64 },
//!   "wrap": { "nonce": b64, "ct": b64 },
//!   "data": { "nonce": b64, "ct": b64 } }
//! ```
//!
//! * The data is sealed with XChaCha20-Poly1305 under a random 256-bit data key,
//!   with a fresh nonce on every write.
//! * In `keychain` mode the data key is kept in the OS keychain.
//! * In `password` mode it is wrapped under a key derived from the master
//!   password with Argon2id. `kdf` and `wrap` are only present in this mode.
//! * The header is bound into each seal, so editing it makes decryption fail.
//! * The plaintext is padded to 4 KiB so the size doesn't reveal the number of sessions.

use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 24;
const SALT_LEN: usize = 16;
const FORMAT: u32 = 1;
const PAD_TO: usize = 4096;
/// Files bigger than this aren't ours (a vault with thousands of sessions is far smaller).
pub const MAX_FILE_BYTES: usize = 32 * 1024 * 1024;

/// A 256-bit key that is wiped from memory when dropped.
pub type Key = Zeroizing<[u8; KEY_LEN]>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultError {
    /// Not a vault file, or damaged.
    Malformed,
    /// Written by a newer SanTerm.
    Unsupported,
    /// Wrong key or password, or the file was modified.
    Authentication,
    /// Unusable key-derivation settings.
    Params,
    /// The system's random number generator failed.
    Random,
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            VaultError::Malformed => "The saved-data file is damaged or isn't a SanTerm vault.",
            VaultError::Unsupported => "The saved-data file was written by a newer version of SanTerm.",
            VaultError::Authentication => "Wrong password, or the saved-data file was modified.",
            VaultError::Params => "The saved-data file has unusable encryption settings.",
            VaultError::Random => "The system couldn't provide secure random numbers.",
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Keychain,
    Password,
}

impl Mode {
    fn as_str(self) -> &'static str {
        match self {
            Mode::Keychain => "keychain",
            Mode::Password => "password",
        }
    }
}

/// Argon2id cost. `m` is in KiB.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdfParams {
    pub m: u32,
    pub t: u32,
    pub p: u32,
}

impl KdfParams {
    /// 64 MiB and 3 passes: about half a second on a laptop.
    pub const STRONG: KdfParams = KdfParams { m: 64 * 1024, t: 3, p: 1 };
}

// Limits on what a file may ask for, so a tampered file can't make us allocate gigabytes.
const MAX_M: u32 = 1024 * 1024; // 1 GiB
const MAX_T: u32 = 16;
const MAX_P: u32 = 16;

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Kdf {
    alg: String,
    m: u32,
    t: u32,
    p: u32,
    #[serde(with = "b64")]
    salt: Vec<u8>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Sealed {
    #[serde(with = "b64")]
    nonce: Vec<u8>,
    #[serde(with = "b64")]
    ct: Vec<u8>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Envelope {
    v: u32,
    mode: Mode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kdf: Option<Kdf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wrap: Option<Sealed>,
    data: Sealed,
}

mod b64 {
    use super::B64;
    use base64::Engine;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&B64.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(d)?;
        B64.decode(text).map_err(serde::de::Error::custom)
    }
}

fn fill_random(buf: &mut [u8]) -> Result<(), VaultError> {
    getrandom::fill(buf).map_err(|_| VaultError::Random)
}

pub fn random_key() -> Result<Key, VaultError> {
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    fill_random(&mut key[..])?;
    Ok(key)
}

/// Turns a master password into a 256-bit key.
fn derive_kek(password: &str, kdf: &Kdf) -> Result<Key, VaultError> {
    let params = Params::new(kdf.m, kdf.t, kdf.p, Some(KEY_LEN)).map_err(|_| VaultError::Params)?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    argon
        .hash_password_into(password.as_bytes(), &kdf.salt, &mut out[..])
        .map_err(|_| VaultError::Params)?;
    Ok(out)
}

fn seal(key: &[u8; KEY_LEN], aad: &[u8], plaintext: &[u8]) -> Result<Sealed, VaultError> {
    let mut nonce = [0u8; NONCE_LEN];
    fill_random(&mut nonce)?;
    let cipher = XChaCha20Poly1305::new(key.into());
    let ct = cipher
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: plaintext, aad })
        .map_err(|_| VaultError::Authentication)?;
    Ok(Sealed { nonce: nonce.to_vec(), ct })
}

fn open_sealed(key: &[u8; KEY_LEN], aad: &[u8], sealed: &Sealed) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    if sealed.nonce.len() != NONCE_LEN {
        return Err(VaultError::Malformed);
    }
    let cipher = XChaCha20Poly1305::new(key.into());
    cipher
        .decrypt(XNonce::from_slice(&sealed.nonce), Payload { msg: &sealed.ct, aad })
        .map(Zeroizing::new)
        .map_err(|_| VaultError::Authentication)
}

/// `[len: u32 LE][data][zeros]`, a multiple of `PAD_TO` long.
fn pad(data: &[u8]) -> Zeroizing<Vec<u8>> {
    let total = (4 + data.len()).div_ceil(PAD_TO) * PAD_TO;
    let mut out = Zeroizing::new(Vec::with_capacity(total));
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    out.resize(total, 0);
    out
}

fn unpad(padded: Zeroizing<Vec<u8>>) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    let len_bytes: [u8; 4] = padded.get(..4).and_then(|b| b.try_into().ok()).ok_or(VaultError::Malformed)?;
    let len = u32::from_le_bytes(len_bytes) as usize;
    let body = padded.get(4..4 + len).ok_or(VaultError::Malformed)?;
    Ok(Zeroizing::new(body.to_vec()))
}

impl Envelope {
    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// Reads and sanity-checks a vault file. Does not decrypt anything.
    pub fn parse(bytes: &[u8]) -> Result<Envelope, VaultError> {
        if bytes.len() > MAX_FILE_BYTES {
            return Err(VaultError::Malformed);
        }
        let env: Envelope = serde_json::from_slice(bytes).map_err(|_| VaultError::Malformed)?;
        if env.v != FORMAT {
            return Err(if env.v > FORMAT { VaultError::Unsupported } else { VaultError::Malformed });
        }
        if env.data.nonce.len() != NONCE_LEN {
            return Err(VaultError::Malformed);
        }
        match (env.mode, &env.kdf, &env.wrap) {
            (Mode::Keychain, None, None) => {}
            (Mode::Password, Some(kdf), Some(wrap)) => {
                if kdf.alg != "argon2id"
                    || kdf.salt.len() < SALT_LEN
                    || kdf.m > MAX_M
                    || kdf.t > MAX_T
                    || kdf.p > MAX_P
                    || wrap.nonce.len() != NONCE_LEN
                {
                    return Err(VaultError::Params);
                }
            }
            _ => return Err(VaultError::Malformed),
        }
        Ok(env)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        serde_json::to_vec_pretty(self).expect("an envelope always serializes")
    }

    /// The associated data for one seal. It covers the whole header, so any edit
    /// to the mode or KDF settings breaks decryption.
    fn aad(&self, purpose: &str) -> Vec<u8> {
        let mut aad = format!("SanTerm vault\0{purpose}\0v={};mode={};", self.v, self.mode.as_str()).into_bytes();
        if let Some(kdf) = &self.kdf {
            aad.extend_from_slice(format!("kdf={};m={};t={};p={};salt=", kdf.alg, kdf.m, kdf.t, kdf.p).as_bytes());
            aad.extend_from_slice(&kdf.salt);
        }
        aad
    }

    /// A vault whose data key is kept in the system keychain.
    pub fn create_keychain(dek: &Key, data: &[u8]) -> Result<Envelope, VaultError> {
        let mut env = Envelope {
            v: FORMAT,
            mode: Mode::Keychain,
            kdf: None,
            wrap: None,
            data: Sealed { nonce: vec![], ct: vec![] },
        };
        env.data = seal(dek, &env.aad("data"), &pad(data))?;
        Ok(env)
    }

    /// A vault whose data key is protected by `password`.
    pub fn create_password(dek: &Key, password: &str, params: KdfParams, data: &[u8]) -> Result<Envelope, VaultError> {
        let mut salt = vec![0u8; SALT_LEN];
        fill_random(&mut salt)?;
        let kdf = Kdf { alg: "argon2id".into(), m: params.m, t: params.t, p: params.p, salt };
        let kek = derive_kek(password, &kdf)?;
        let mut env = Envelope {
            v: FORMAT,
            mode: Mode::Password,
            kdf: Some(kdf),
            wrap: None,
            data: Sealed { nonce: vec![], ct: vec![] },
        };
        env.wrap = Some(seal(&kek, &env.aad("wrap"), &dek[..])?);
        env.data = seal(dek, &env.aad("data"), &pad(data))?;
        Ok(env)
    }

    /// The same vault with new contents: header and wrapped key are kept, the
    /// data is sealed again under a fresh nonce.
    pub fn with_data(&self, dek: &Key, data: &[u8]) -> Result<Envelope, VaultError> {
        let mut env = self.clone();
        env.data = seal(dek, &env.aad("data"), &pad(data))?;
        Ok(env)
    }

    /// Recovers the data key from a master password.
    pub fn unwrap_key(&self, password: &str) -> Result<Key, VaultError> {
        let (Some(kdf), Some(wrap)) = (&self.kdf, &self.wrap) else {
            return Err(VaultError::Malformed);
        };
        let kek = derive_kek(password, kdf)?;
        let raw = open_sealed(&kek, &self.aad("wrap"), wrap)?;
        let bytes: [u8; KEY_LEN] = raw.as_slice().try_into().map_err(|_| VaultError::Malformed)?;
        Ok(Zeroizing::new(bytes))
    }

    pub fn open(&self, dek: &Key) -> Result<Zeroizing<Vec<u8>>, VaultError> {
        unpad(open_sealed(dek, &self.aad("data"), &self.data)?)
    }
}

pub fn encode_key(key: &Key) -> Zeroizing<String> {
    Zeroizing::new(B64.encode(&key[..]))
}

pub fn decode_key(text: &str) -> Option<Key> {
    let raw = Zeroizing::new(B64.decode(text.trim()).ok()?);
    let bytes: [u8; KEY_LEN] = raw.as_slice().try_into().ok()?;
    Some(Zeroizing::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Cheap settings so the tests run quickly; the format is the same.
    const FAST: KdfParams = KdfParams { m: 8, t: 1, p: 1 };

    fn key() -> Key {
        random_key().unwrap()
    }

    #[test]
    fn keychain_vault_round_trips() {
        let dek = key();
        let env = Envelope::create_keychain(&dek, b"hello sessions").unwrap();
        let reread = Envelope::parse(&env.to_bytes()).unwrap();
        assert_eq!(reread.mode(), Mode::Keychain);
        assert_eq!(&**reread.open(&dek).unwrap(), b"hello sessions");
    }

    #[test]
    fn password_vault_round_trips_and_rejects_a_wrong_password() {
        let dek = key();
        let env = Envelope::create_password(&dek, "correct horse battery", FAST, b"secret data").unwrap();
        let reread = Envelope::parse(&env.to_bytes()).unwrap();
        let recovered = reread.unwrap_key("correct horse battery").unwrap();
        assert_eq!(&recovered[..], &dek[..]);
        assert_eq!(&**reread.open(&recovered).unwrap(), b"secret data");
        assert_eq!(reread.unwrap_key("correct horse batterz").unwrap_err(), VaultError::Authentication);
        assert_eq!(reread.unwrap_key("").unwrap_err(), VaultError::Authentication);
    }

    #[test]
    fn the_file_contains_no_plaintext() {
        let dek = key();
        let data = br#"{"sessions":[{"host":"db.internal.example","username":"deploy","password":"hunter2-hunter2"}]}"#;
        let env = Envelope::create_password(&dek, "a long master password", FAST, data).unwrap();
        let text = String::from_utf8(env.to_bytes()).unwrap();
        for needle in ["db.internal.example", "deploy", "hunter2", "sessions", "username"] {
            assert!(!text.contains(needle), "file leaks {needle:?}");
        }
        let env = Envelope::create_keychain(&dek, data).unwrap();
        let text = String::from_utf8(env.to_bytes()).unwrap();
        assert!(!text.contains("db.internal") && !text.contains("hunter2"));
    }

    #[test]
    fn a_wrong_key_is_rejected() {
        let env = Envelope::create_keychain(&key(), b"data").unwrap();
        assert_eq!(env.open(&key()).unwrap_err(), VaultError::Authentication);
    }

    #[test]
    fn any_flipped_bit_in_the_ciphertext_is_detected() {
        let dek = key();
        let env = Envelope::create_keychain(&dek, b"data").unwrap();
        for i in 0..env.data.ct.len() {
            let mut bad = env.clone();
            bad.data.ct[i] ^= 1;
            assert_eq!(bad.open(&dek).unwrap_err(), VaultError::Authentication, "byte {i}");
        }
        let mut bad = env.clone();
        bad.data.nonce[0] ^= 1;
        assert_eq!(bad.open(&dek).unwrap_err(), VaultError::Authentication);
        let mut bad = env.clone();
        bad.data.ct.pop();
        assert_eq!(bad.open(&dek).unwrap_err(), VaultError::Authentication);
    }

    #[test]
    fn editing_the_header_breaks_decryption_instead_of_downgrading_it() {
        let dek = key();
        let env = Envelope::create_password(&dek, "a long master password", FAST, b"data").unwrap();

        // Weaker KDF settings: the wrapped key no longer opens.
        let mut weaker = env.clone();
        weaker.kdf.as_mut().unwrap().t = 2;
        assert!(weaker.unwrap_key("a long master password").is_err());

        // A different salt, likewise.
        let mut resalted = env.clone();
        resalted.kdf.as_mut().unwrap().salt[0] ^= 1;
        assert!(resalted.unwrap_key("a long master password").is_err());

        // Even with the right data key, a flipped mode fails authentication.
        let mut relabelled = env.clone();
        relabelled.mode = Mode::Keychain;
        assert_eq!(relabelled.open(&dek).unwrap_err(), VaultError::Authentication);
    }

    #[test]
    fn a_wrapped_key_cannot_be_swapped_between_purposes() {
        // The "wrap" and "data" seals use different associated data, so one can't
        // be moved into the other's slot.
        let dek = key();
        let env = Envelope::create_password(&dek, "a long master password", FAST, b"data").unwrap();
        let mut swapped = env.clone();
        swapped.data = swapped.wrap.clone().unwrap();
        assert!(swapped.open(&dek).is_err());
    }

    #[test]
    fn every_write_uses_a_fresh_nonce_and_looks_different() {
        let dek = key();
        let env = Envelope::create_keychain(&dek, b"same data").unwrap();
        let again = env.with_data(&dek, b"same data").unwrap();
        assert_ne!(env.data.nonce, again.data.nonce);
        assert_ne!(env.data.ct, again.data.ct);
        assert_eq!(&**again.open(&dek).unwrap(), b"same data");
    }

    #[test]
    fn with_data_keeps_the_password_working() {
        let dek = key();
        let env = Envelope::create_password(&dek, "a long master password", FAST, b"one").unwrap();
        let next = env.with_data(&dek, b"two").unwrap();
        let recovered = Envelope::parse(&next.to_bytes()).unwrap().unwrap_key("a long master password").unwrap();
        assert_eq!(&**next.open(&recovered).unwrap(), b"two");
    }

    #[test]
    fn the_size_does_not_reveal_small_changes() {
        let dek = key();
        let small = Envelope::create_keychain(&dek, &[b'a'; 10]).unwrap().to_bytes().len();
        let bigger = Envelope::create_keychain(&dek, &[b'a'; 3000]).unwrap().to_bytes().len();
        assert_eq!(small, bigger, "padded to the same block");
        let two_blocks = Envelope::create_keychain(&dek, &[b'a'; 5000]).unwrap().to_bytes().len();
        assert!(two_blocks > bigger);
    }

    #[test]
    fn nonsense_and_hostile_files_are_refused_not_trusted() {
        assert_eq!(Envelope::parse(b"").unwrap_err(), VaultError::Malformed);
        assert_eq!(Envelope::parse(b"{ not json").unwrap_err(), VaultError::Malformed);
        assert_eq!(Envelope::parse(b"{}").unwrap_err(), VaultError::Malformed);

        let dek = key();
        let good = Envelope::create_password(&dek, "a long master password", FAST, b"x").unwrap();

        // A newer format is reported as such, not as damage.
        let mut future = good.clone();
        future.v = 2;
        assert_eq!(Envelope::parse(&future.to_bytes()).unwrap_err(), VaultError::Unsupported);

        // A file asking for gigabytes of memory is refused before any work is done.
        let mut greedy = good.clone();
        greedy.kdf.as_mut().unwrap().m = u32::MAX;
        assert_eq!(Envelope::parse(&greedy.to_bytes()).unwrap_err(), VaultError::Params);
        let mut slow = good.clone();
        slow.kdf.as_mut().unwrap().t = 1_000_000;
        assert_eq!(Envelope::parse(&slow.to_bytes()).unwrap_err(), VaultError::Params);

        // Password mode without its key material, or keychain mode with some, is inconsistent.
        let mut no_wrap = good.clone();
        no_wrap.wrap = None;
        assert_eq!(Envelope::parse(&no_wrap.to_bytes()).unwrap_err(), VaultError::Malformed);
        let mut stray = Envelope::create_keychain(&dek, b"x").unwrap();
        stray.kdf = good.kdf.clone();
        assert_eq!(Envelope::parse(&stray.to_bytes()).unwrap_err(), VaultError::Malformed);

        // Wrong nonce length and an unknown KDF.
        let mut short_nonce = good.clone();
        short_nonce.data.nonce.pop();
        assert_eq!(Envelope::parse(&short_nonce.to_bytes()).unwrap_err(), VaultError::Malformed);
        let mut other_kdf = good.clone();
        other_kdf.kdf.as_mut().unwrap().alg = "md5".into();
        assert_eq!(Envelope::parse(&other_kdf.to_bytes()).unwrap_err(), VaultError::Params);

        assert_eq!(Envelope::parse(&vec![b' '; MAX_FILE_BYTES + 1]).unwrap_err(), VaultError::Malformed);
    }

    #[test]
    fn keys_encode_and_decode() {
        let k = key();
        let text = encode_key(&k);
        assert_eq!(&decode_key(&text).unwrap()[..], &k[..]);
        assert!(decode_key("not base64!!").is_none());
        assert!(decode_key("AAAA").is_none(), "wrong length");
    }
}
