//! Client de l'API d'administration de MAS.
//!
//! Authentification : `client_credentials` (portée `urn:mas:admin`) avec `client_secret_basic`.
//! Le jeton est gardé en mémoire jusqu'à son expiration. Ce client n'écrit jamais de jeton, de
//! secret ni de mot de passe dans les journaux (pas de `Debug`, corps de requête jamais tracés).

use std::time::{Duration, Instant};

use anyhow::Context;
use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::Deserialize;
use tokio::sync::Mutex;

/// On renouvelle le jeton un peu avant son expiration.
const EXPIRY_MARGIN: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: Option<u64>,
}

struct CachedToken {
    token: String,
    valid_until: Instant,
}

/// Échec d'un appel à MAS : un statut HTTP que l'appelant sait interpréter, ou autre chose.
#[derive(Debug)]
pub enum MasError {
    Status(StatusCode),
    Other(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for MasError {
    fn from(e: E) -> Self {
        MasError::Other(e.into())
    }
}

pub struct MasUser {
    pub id: String,
    pub admin: bool,
}

/// Compte actif de la liste des membres.
pub struct MasMember {
    pub username: String,
    pub admin: bool,
}

#[derive(Deserialize)]
struct UserList {
    data: Vec<ListedUser>,
}

#[derive(Deserialize)]
struct ListedUser {
    attributes: ListedAttributes,
    meta: ListedMeta,
}

#[derive(Deserialize)]
struct ListedAttributes {
    username: String,
    #[serde(default)]
    admin: bool,
    locked_at: Option<String>,
    deactivated_at: Option<String>,
}

#[derive(Deserialize)]
struct ListedMeta {
    page: ListedPage,
}

#[derive(Deserialize)]
struct ListedPage {
    cursor: String,
}

#[derive(Deserialize)]
struct UserEnvelope {
    data: UserData,
}

#[derive(Deserialize)]
struct UserData {
    id: String,
    attributes: UserAttributes,
}

#[derive(Deserialize)]
struct UserAttributes {
    #[serde(default)]
    admin: bool,
}

/// Session personnelle créée dans MAS : l'identifiant (stable) et le jeton (secret).
pub struct PersonalSession {
    pub id: String,
    pub access_token: String,
}

#[derive(Deserialize)]
struct SessionEnvelope {
    data: SessionData,
}

#[derive(Deserialize)]
struct SessionData {
    id: String,
    attributes: SessionAttributes,
}

#[derive(Deserialize)]
struct SessionAttributes {
    access_token: Option<String>,
}

impl SessionEnvelope {
    fn into_session(self) -> Result<PersonalSession, MasError> {
        Ok(PersonalSession {
            id: self.data.id,
            access_token: self
                .data
                .attributes
                .access_token
                .context("MAS n'a pas renvoyé de jeton pour la session personnelle")?,
        })
    }
}

pub struct MasClient {
    http: Client,
    /// URL de base de MAS, sans `/` final
    base: String,
    client_id: String,
    client_secret: String,
    token: Mutex<Option<CachedToken>>,
}

impl MasClient {
    pub fn new(http: Client, base: &str, client_id: &str, client_secret: &str) -> Self {
        Self {
            http,
            base: base.trim_end_matches('/').to_owned(),
            client_id: client_id.to_owned(),
            client_secret: client_secret.to_owned(),
            token: Mutex::new(None),
        }
    }

    async fn access_token(&self) -> anyhow::Result<String> {
        let mut cache = self.token.lock().await;
        if let Some(t) = cache.as_ref().filter(|t| t.valid_until > Instant::now()) {
            return Ok(t.token.clone());
        }
        let resp = self
            .http
            .post(format!("{}/oauth2/token", self.base))
            .basic_auth(&self.client_id, Some(&self.client_secret))
            .form(&[
                ("grant_type", "client_credentials"),
                ("scope", "urn:mas:admin"),
            ])
            .send()
            .await
            .context("appel du point de jeton MAS")?;
        anyhow::ensure!(
            resp.status().is_success(),
            "MAS a refusé le jeton admin ({})",
            resp.status()
        );
        let body: TokenResponse = resp.json().await.context("réponse du jeton MAS")?;
        let lifetime = Duration::from_secs(body.expires_in.unwrap_or(300));
        *cache = Some(CachedToken {
            token: body.access_token.clone(),
            valid_until: Instant::now() + lifetime.saturating_sub(EXPIRY_MARGIN),
        });
        Ok(body.access_token)
    }

    async fn forget_token(&self) {
        *self.token.lock().await = None;
    }

    /// Envoie une requête admin ; si MAS répond 401 (jeton révoqué ou expiré plus tôt que prévu),
    /// renouvelle le jeton et réessaie une fois.
    async fn send(
        &self,
        build: impl Fn(&Client, &str) -> RequestBuilder,
    ) -> Result<Response, MasError> {
        for attempt in 0..2 {
            let token = self.access_token().await?;
            let resp = build(&self.http, &self.base)
                .bearer_auth(token)
                .send()
                .await
                .context("appel de l'API admin MAS")?;
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                self.forget_token().await;
                continue;
            }
            return Ok(resp);
        }
        unreachable!("la boucle rend toujours une réponse à la 2e tentative")
    }

    fn ok(resp: Response) -> Result<Response, MasError> {
        if resp.status().is_success() {
            Ok(resp)
        } else {
            Err(MasError::Status(resp.status()))
        }
    }

    /// Compte MAS d'un identifiant (partie locale), `None` s'il n'existe pas.
    pub async fn user_by_username(&self, username: &str) -> Result<Option<MasUser>, MasError> {
        let username = username.to_owned();
        let resp = self
            .send(|c, base| c.get(format!("{base}/api/admin/v1/users/by-username/{username}")))
            .await?;
        if resp.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let env: UserEnvelope = Self::ok(resp)?.json().await?;
        Ok(Some(MasUser {
            id: env.data.id,
            admin: env.data.attributes.admin,
        }))
    }

    /// Comptes actifs (ni verrouillés ni désactivés), toutes pages confondues.
    pub async fn list_active_users(&self) -> Result<Vec<MasMember>, MasError> {
        const PAGE_SIZE: usize = 100;
        let mut members = Vec::new();
        let mut after: Option<String> = None;
        loop {
            let cursor = after.clone();
            let resp = self
                .send(|c, base| {
                    // Le curseur est un identifiant ULID fourni par MAS : pas d'échappement utile.
                    let mut url = format!(
                        "{base}/api/admin/v1/users?filter[status]=active&count=false&page[first]={PAGE_SIZE}"
                    );
                    if let Some(a) = &cursor {
                        url.push_str(&format!("&page[after]={a}"));
                    }
                    c.get(url)
                })
                .await?;
            let page: UserList = Self::ok(resp)?.json().await?;
            let n = page.data.len();
            after = page.data.last().map(|u| u.meta.page.cursor.clone());
            members.extend(
                page.data
                    .into_iter()
                    .filter(|u| {
                        u.attributes.locked_at.is_none() && u.attributes.deactivated_at.is_none()
                    })
                    .map(|u| MasMember {
                        username: u.attributes.username,
                        admin: u.attributes.admin,
                    }),
            );
            if n < PAGE_SIZE {
                return Ok(members);
            }
        }
    }

    /// Crée un compte sans mot de passe et renvoie son identifiant MAS.
    pub async fn create_user(&self, username: &str) -> Result<String, MasError> {
        let body = serde_json::json!({ "username": username });
        let resp = self
            .send(|c, base| c.post(format!("{base}/api/admin/v1/users")).json(&body))
            .await?;
        let env: UserEnvelope = Self::ok(resp)?.json().await?;
        Ok(env.data.id)
    }

    pub async fn set_password(&self, user_id: &str, password: &str) -> Result<(), MasError> {
        let body = serde_json::json!({ "password": password });
        let resp = self
            .send(|c, base| {
                c.post(format!("{base}/api/admin/v1/users/{user_id}/set-password"))
                    .json(&body)
            })
            .await?;
        Self::ok(resp).map(|_| ())
    }

    pub async fn deactivate(&self, user_id: &str) -> Result<(), MasError> {
        let resp = self
            .send(|c, base| {
                c.post(format!("{base}/api/admin/v1/users/{user_id}/deactivate"))
                    .json(&serde_json::json!({}))
            })
            .await?;
        Self::ok(resp).map(|_| ())
    }

    /// Crée une session personnelle pour `actor_user_id` (identifiant MAS) : un jeton d'accès Matrix
    /// qui expire au bout de `expires_in` secondes (voir [`MasClient::regenerate_personal_session`]).
    /// Le jeton n'est renvoyé qu'à cet appel.
    pub async fn create_personal_session(
        &self,
        actor_user_id: &str,
        human_name: &str,
        scope: &str,
        expires_in: u32,
    ) -> Result<PersonalSession, MasError> {
        let body = serde_json::json!({
            "actor_user_id": actor_user_id,
            "human_name": human_name,
            "scope": scope,
            "expires_in": expires_in,
        });
        let resp = self
            .send(|c, base| {
                c.post(format!("{base}/api/admin/v1/personal-sessions"))
                    .json(&body)
            })
            .await?;
        read_session(Self::ok(resp)?).await
    }

    /// Remplace le jeton d'une session personnelle par un nouveau. MAS répond 422 si la session a
    /// été révoquée, 404 si elle n'existe plus : l'appelant doit alors en créer une nouvelle.
    pub async fn regenerate_personal_session(
        &self,
        session_id: &str,
        expires_in: u32,
    ) -> Result<PersonalSession, MasError> {
        let body = serde_json::json!({ "expires_in": expires_in });
        let resp = self
            .send(|c, base| {
                c.post(format!(
                    "{base}/api/admin/v1/personal-sessions/{session_id}/regenerate"
                ))
                .json(&body)
            })
            .await?;
        read_session(Self::ok(resp)?).await
    }
}

async fn read_session(resp: Response) -> Result<PersonalSession, MasError> {
    resp.json::<SessionEnvelope>().await?.into_session()
}
