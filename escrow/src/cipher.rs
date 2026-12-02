//! Chiffrement au repos des clés de récupération (AES-256-GCM).
//! L'identifiant de l'utilisateur sert de données associées (AAD) : une ligne copiée
//! sur un autre utilisateur en base devient indéchiffrable.

use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};

pub const NONCE_LEN: usize = 12;

pub struct Sealed {
    pub nonce: [u8; NONCE_LEN],
    pub ciphertext: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CipherError {
    InvalidMasterKey,
    InvalidNonce,
    Encrypt,
    Decrypt,
}

impl std::fmt::Display for CipherError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let msg = match self {
            CipherError::InvalidMasterKey => "clé serveur : 32 octets attendus",
            CipherError::InvalidNonce => "nonce invalide",
            CipherError::Encrypt => "chiffrement impossible",
            CipherError::Decrypt => "déchiffrement impossible",
        };
        f.write_str(msg)
    }
}

impl std::error::Error for CipherError {}

pub struct KeyCipher(Aes256Gcm);

impl KeyCipher {
    pub fn new(master_key: &[u8]) -> Result<Self, CipherError> {
        Aes256Gcm::new_from_slice(master_key)
            .map(Self)
            .map_err(|_| CipherError::InvalidMasterKey)
    }

    pub fn seal(&self, user_id: &str, plaintext: &[u8]) -> Result<Sealed, CipherError> {
        let mut nonce = [0u8; NONCE_LEN];
        rand::fill(&mut nonce);
        let ciphertext = self
            .0
            .encrypt(
                &Nonce::from(nonce),
                Payload {
                    msg: plaintext,
                    aad: user_id.as_bytes(),
                },
            )
            .map_err(|_| CipherError::Encrypt)?;
        Ok(Sealed { nonce, ciphertext })
    }

    pub fn open(
        &self,
        user_id: &str,
        nonce: &[u8],
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, CipherError> {
        let nonce = Nonce::try_from(nonce).map_err(|_| CipherError::InvalidNonce)?;
        self.0
            .decrypt(
                &nonce,
                Payload {
                    msg: ciphertext,
                    aad: user_id.as_bytes(),
                },
            )
            .map_err(|_| CipherError::Decrypt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cipher() -> KeyCipher {
        KeyCipher::new(&[7u8; 32]).unwrap()
    }

    #[test]
    fn roundtrip() {
        let c = cipher();
        let sealed = c.seal("@alice:localhost", b"secret").unwrap();
        assert_eq!(
            c.open("@alice:localhost", &sealed.nonce, &sealed.ciphertext)
                .unwrap(),
            b"secret"
        );
    }

    #[test]
    fn ciphertext_does_not_contain_plaintext() {
        let sealed = cipher().seal("@alice:localhost", &[42u8; 32]).unwrap();
        assert_ne!(&sealed.ciphertext[..32], &[42u8; 32]);
        assert_eq!(sealed.ciphertext.len(), 32 + 16, "32 octets + tag GCM");
    }

    #[test]
    fn nonce_is_random() {
        let c = cipher();
        let a = c.seal("@alice:localhost", b"x").unwrap();
        let b = c.seal("@alice:localhost", b"x").unwrap();
        assert_ne!(a.nonce, b.nonce);
        assert_ne!(a.ciphertext, b.ciphertext);
    }

    #[test]
    fn bound_to_user_id() {
        let c = cipher();
        let sealed = c.seal("@alice:localhost", b"secret").unwrap();
        assert_eq!(
            c.open("@mallory:localhost", &sealed.nonce, &sealed.ciphertext),
            Err(CipherError::Decrypt)
        );
    }

    #[test]
    fn wrong_master_key_fails() {
        let sealed = cipher().seal("@alice:localhost", b"secret").unwrap();
        let other = KeyCipher::new(&[8u8; 32]).unwrap();
        assert_eq!(
            other.open("@alice:localhost", &sealed.nonce, &sealed.ciphertext),
            Err(CipherError::Decrypt)
        );
    }

    #[test]
    fn tampered_ciphertext_fails() {
        let c = cipher();
        let mut sealed = c.seal("@alice:localhost", b"secret").unwrap();
        sealed.ciphertext[0] ^= 1;
        assert_eq!(
            c.open("@alice:localhost", &sealed.nonce, &sealed.ciphertext),
            Err(CipherError::Decrypt)
        );
    }

    #[test]
    fn rejects_bad_master_key_and_nonce() {
        assert!(matches!(
            KeyCipher::new(&[0u8; 16]),
            Err(CipherError::InvalidMasterKey)
        ));
        assert_eq!(
            cipher().open("@a:b", &[0u8; 5], b"x"),
            Err(CipherError::InvalidNonce)
        );
    }
}
