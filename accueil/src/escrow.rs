//! Client de la route admin du séquestre (`DELETE /v1/admin/recovery-key/{user_id}`).
//!
//! Authentifié par un secret partagé, lu depuis un fichier au démarrage. Le secret n'est jamais
//! journalisé et l'URL ne le contient pas.

use std::time::Duration;

use anyhow::Context;
use reqwest::{Client, StatusCode, Url};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

pub struct EscrowClient {
    http: Client,
    /// URL du séquestre, sans `/` final
    base: String,
    secret: String,
}

impl EscrowClient {
    pub fn new(http: Client, base: &str, secret: &str) -> Self {
        Self {
            http,
            base: base.trim_end_matches('/').to_owned(),
            secret: secret.to_owned(),
        }
    }

    /// Efface l'entrée de la personne (`@nom:serveur`). Idempotent côté séquestre.
    pub async fn delete_key(&self, user_id: &str) -> anyhow::Result<()> {
        let mut url = Url::parse(&self.base).context("URL du séquestre")?;
        url.path_segments_mut()
            .map_err(|()| anyhow::anyhow!("URL du séquestre invalide"))?
            .pop_if_empty()
            .extend(["v1", "admin", "recovery-key", user_id]);
        let resp = self
            .http
            .delete(url)
            .bearer_auth(&self.secret)
            .timeout(REQUEST_TIMEOUT)
            .send()
            .await
            .context("appel du séquestre")?;
        anyhow::ensure!(
            resp.status() == StatusCode::NO_CONTENT || resp.status().is_success(),
            "le séquestre a répondu {}",
            resp.status()
        );
        Ok(())
    }
}
