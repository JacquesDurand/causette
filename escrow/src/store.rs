//! Stockage des clés scellées : Postgres en production, mémoire pour les tests.

use std::{collections::HashMap, future::Future, sync::Mutex};

use sqlx::PgPool;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredKey {
    pub key_id: String,
    pub nonce: Vec<u8>,
    pub ciphertext: Vec<u8>,
}

pub trait KeyStore: Send + Sync + 'static {
    fn get(&self, user_id: &str) -> impl Future<Output = anyhow::Result<Option<StoredKey>>> + Send;
    fn put(&self, user_id: &str, key: StoredKey)
    -> impl Future<Output = anyhow::Result<()>> + Send;
    fn delete(&self, user_id: &str) -> impl Future<Output = anyhow::Result<()>> + Send;
}

pub struct PgKeyStore(pub PgPool);

impl PgKeyStore {
    pub async fn migrate(&self) -> anyhow::Result<()> {
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS recovery_keys (
                user_id    TEXT PRIMARY KEY,
                key_id     TEXT NOT NULL,
                nonce      BYTEA NOT NULL,
                ciphertext BYTEA NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )",
        )
        .execute(&self.0)
        .await?;
        Ok(())
    }
}

impl KeyStore for PgKeyStore {
    async fn get(&self, user_id: &str) -> anyhow::Result<Option<StoredKey>> {
        let row: Option<(String, Vec<u8>, Vec<u8>)> = sqlx::query_as(
            "SELECT key_id, nonce, ciphertext FROM recovery_keys WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_optional(&self.0)
        .await?;
        Ok(row.map(|(key_id, nonce, ciphertext)| StoredKey {
            key_id,
            nonce,
            ciphertext,
        }))
    }

    async fn put(&self, user_id: &str, key: StoredKey) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO recovery_keys (user_id, key_id, nonce, ciphertext, updated_at)
             VALUES ($1, $2, $3, $4, now())
             ON CONFLICT (user_id) DO UPDATE
               SET key_id = EXCLUDED.key_id, nonce = EXCLUDED.nonce,
                   ciphertext = EXCLUDED.ciphertext, updated_at = now()",
        )
        .bind(user_id)
        .bind(&key.key_id)
        .bind(&key.nonce)
        .bind(&key.ciphertext)
        .execute(&self.0)
        .await?;
        Ok(())
    }

    async fn delete(&self, user_id: &str) -> anyhow::Result<()> {
        sqlx::query("DELETE FROM recovery_keys WHERE user_id = $1")
            .bind(user_id)
            .execute(&self.0)
            .await?;
        Ok(())
    }
}

#[derive(Default)]
pub struct MemoryKeyStore(pub Mutex<HashMap<String, StoredKey>>);

impl KeyStore for MemoryKeyStore {
    async fn get(&self, user_id: &str) -> anyhow::Result<Option<StoredKey>> {
        Ok(self.0.lock().unwrap().get(user_id).cloned())
    }

    async fn put(&self, user_id: &str, key: StoredKey) -> anyhow::Result<()> {
        self.0.lock().unwrap().insert(user_id.to_owned(), key);
        Ok(())
    }

    async fn delete(&self, user_id: &str) -> anyhow::Result<()> {
        self.0.lock().unwrap().remove(user_id);
        Ok(())
    }
}
