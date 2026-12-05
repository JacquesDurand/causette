//! Service de séquestre de la clé de récupération Matrix.
//!
//! Modèle de menace assumé (MVP) : l'administrateur de l'instance est de confiance.
//! Le service garde, pour chaque utilisateur, la clé de son coffre de secrets Matrix
//! afin qu'un nouvel appareil (ou un mot de passe oublié) ne fasse jamais perdre l'historique.
//!
//! - Authentification : jeton d'accès Matrix de l'utilisateur, vérifié via `whoami` sur le homeserver.
//! - Au repos : clé chiffrée (voir [`cipher`]), liée à l'identifiant de l'utilisateur.
//! - Route admin `DELETE /v1/admin/recovery-key/{user_id}` : réservée au service accueil (départ
//!   d'un membre), authentifiée par un secret partagé (`Authorization: Bearer <secret>`, comparé en
//!   temps constant) et distincte de l'authentification par jeton Matrix des routes utilisateur.
//!   Sans secret configuré, la route est désactivée (404). Elle ne sait qu'effacer : jamais lire.

pub mod cipher;
pub mod store;

use std::sync::Arc;

use anyhow::Context;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get},
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

use cipher::KeyCipher;
use store::{KeyStore, StoredKey};

/// Taille d'une clé de coffre de secrets Matrix (AES-256).
pub const SECRET_STORAGE_KEY_LEN: usize = 32;
pub const MAX_KEY_ID_LEN: usize = 255;

pub struct AppState<S> {
    pub store: S,
    pub cipher: KeyCipher,
    pub http: reqwest::Client,
    /// URL du homeserver, sans `/` final
    pub homeserver: String,
    /// Secret partagé avec le service accueil pour la route admin (`None` : route désactivée)
    pub admin_secret: Option<Vec<u8>>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct RecoveryKey {
    pub key_id: String,
    /// Clé brute encodée en base64
    pub key: String,
}

#[derive(Debug)]
pub enum AppError {
    Unauthorized,
    NotFound,
    BadRequest(&'static str),
    Internal(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for AppError {
    fn from(e: E) -> Self {
        AppError::Internal(e.into())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, msg) = match self {
            AppError::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized"),
            AppError::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            AppError::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
            AppError::Internal(e) => {
                tracing::error!("{e:#}");
                (StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
            }
        };
        (status, Json(serde_json::json!({ "error": msg }))).into_response()
    }
}

/// Extrait le jeton d'un en-tête `Authorization: Bearer <jeton>`.
pub fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .filter(|t| !t.is_empty())
}

/// Vérifie le corps d'un PUT et renvoie la clé brute décodée.
pub fn validate_recovery_key(body: &RecoveryKey) -> Result<Vec<u8>, AppError> {
    if body.key_id.is_empty() || body.key_id.len() > MAX_KEY_ID_LEN {
        return Err(AppError::BadRequest("key_id invalide"));
    }
    let key = B64
        .decode(&body.key)
        .map_err(|_| AppError::BadRequest("key: base64 invalide"))?;
    if key.len() != SECRET_STORAGE_KEY_LEN {
        return Err(AppError::BadRequest("key: longueur invalide"));
    }
    Ok(key)
}

#[derive(Deserialize)]
struct Whoami {
    user_id: String,
}

/// Vérifie le jeton Matrix auprès du homeserver et renvoie l'identifiant de l'utilisateur.
async fn authenticate<S>(state: &AppState<S>, headers: &HeaderMap) -> Result<String, AppError> {
    let token = bearer_token(headers).ok_or(AppError::Unauthorized)?;
    let resp = state
        .http
        .get(format!(
            "{}/_matrix/client/v3/account/whoami",
            state.homeserver
        ))
        .bearer_auth(token)
        .send()
        .await
        .context("appel whoami")?;

    match resp.status() {
        s if s.is_success() => Ok(resp
            .json::<Whoami>()
            .await
            .context("réponse whoami")?
            .user_id),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(AppError::Unauthorized),
        s => Err(anyhow::anyhow!("whoami a répondu {s}").into()),
    }
}

async fn get_key<S: KeyStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
) -> Result<Json<RecoveryKey>, AppError> {
    let user_id = authenticate(&state, &headers).await?;
    let stored = state.store.get(&user_id).await?.ok_or(AppError::NotFound)?;
    let key = state
        .cipher
        .open(&user_id, &stored.nonce, &stored.ciphertext)
        .with_context(|| format!("clé de {user_id}"))?;
    tracing::info!(%user_id, "clé de récupération remise");
    Ok(Json(RecoveryKey {
        key_id: stored.key_id,
        key: B64.encode(key),
    }))
}

async fn put_key<S: KeyStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
    Json(body): Json<RecoveryKey>,
) -> Result<StatusCode, AppError> {
    let user_id = authenticate(&state, &headers).await?;
    let key = validate_recovery_key(&body)?;
    let sealed = state.cipher.seal(&user_id, &key)?;
    state
        .store
        .put(
            &user_id,
            StoredKey {
                key_id: body.key_id.clone(),
                nonce: sealed.nonce.to_vec(),
                ciphertext: sealed.ciphertext,
            },
        )
        .await?;
    tracing::info!(%user_id, key_id = %body.key_id, "clé de récupération enregistrée");
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_key<S: KeyStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
) -> Result<StatusCode, AppError> {
    let user_id = authenticate(&state, &headers).await?;
    state.store.delete(&user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Identifiant Matrix plausible (`@nom:serveur`), pour ne pas traiter n'importe quelle chaîne.
fn valid_user_id(user_id: &str) -> bool {
    user_id.len() <= MAX_KEY_ID_LEN
        && user_id
            .strip_prefix('@')
            .and_then(|r| r.split_once(':'))
            .is_some_and(|(local, server)| !local.is_empty() && !server.is_empty())
}

/// Vérifie le secret partagé de la route admin, en temps constant.
fn authenticate_admin<S>(state: &AppState<S>, headers: &HeaderMap) -> Result<(), AppError> {
    // Route désactivée tant qu'aucun secret n'est configuré : elle n'existe pas pour l'appelant.
    let secret = state.admin_secret.as_deref().ok_or(AppError::NotFound)?;
    let given = bearer_token(headers).ok_or(AppError::Unauthorized)?;
    if bool::from(given.as_bytes().ct_eq(secret)) {
        Ok(())
    } else {
        Err(AppError::Unauthorized)
    }
}

/// Efface l'entrée d'une personne qui quitte l'association. Idempotent : entrée absente → 204.
async fn admin_delete_key<S: KeyStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
    Path(user_id): Path<String>,
) -> Result<StatusCode, AppError> {
    authenticate_admin(&state, &headers)?;
    if !valid_user_id(&user_id) {
        return Err(AppError::BadRequest("user_id invalide"));
    }
    state.store.delete(&user_id).await?;
    tracing::info!(%user_id, "clé de récupération effacée (route admin)");
    Ok(StatusCode::NO_CONTENT)
}

pub fn router<S: KeyStore>(state: Arc<AppState<S>>, allowed_origins: Vec<HeaderValue>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_methods([Method::GET, Method::PUT, Method::DELETE])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);

    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route(
            "/v1/recovery-key",
            get(get_key::<S>).put(put_key::<S>).delete(delete_key::<S>),
        )
        .route(
            "/v1/admin/recovery-key/{user_id}",
            delete(admin_delete_key::<S>),
        )
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(auth: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, HeaderValue::from_str(auth).unwrap());
        h
    }

    #[test]
    fn user_id_shape() {
        assert!(valid_user_id("@alice:localhost"));
        for bad in [
            "",
            "alice",
            "@alice",
            "@:srv",
            "@a:",
            &format!("@{}:s", "a".repeat(300)),
        ] {
            assert!(!valid_user_id(bad), "{bad}");
        }
    }

    #[test]
    fn bearer_token_parsing() {
        assert_eq!(bearer_token(&headers("Bearer abc")), Some("abc"));
        assert_eq!(bearer_token(&headers("Bearer ")), None);
        assert_eq!(bearer_token(&headers("Basic abc")), None);
        assert_eq!(bearer_token(&HeaderMap::new()), None);
    }

    fn body(key_id: &str, key: &str) -> RecoveryKey {
        RecoveryKey {
            key_id: key_id.into(),
            key: key.into(),
        }
    }

    #[test]
    fn validation_accepts_32_byte_key() {
        let key = B64.encode([1u8; 32]);
        assert_eq!(
            validate_recovery_key(&body("kid", &key)).unwrap(),
            vec![1u8; 32]
        );
    }

    #[test]
    fn validation_rejects_bad_input() {
        let good = B64.encode([1u8; 32]);
        let cases = [
            body("", &good),
            body(&"x".repeat(MAX_KEY_ID_LEN + 1), &good),
            body("kid", "pas du base64 !"),
            body("kid", &B64.encode([1u8; 16])),
            body("kid", &B64.encode([1u8; 64])),
        ];
        for case in cases {
            assert!(
                matches!(validate_recovery_key(&case), Err(AppError::BadRequest(_))),
                "{case:?}"
            );
        }
    }
}
