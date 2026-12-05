//! Service « accueil » : invitations et création des comptes de l'organisation.
//!
//! Il détient seul les identifiants du client admin de MAS (`urn:mas:admin`), c'est pourquoi il est
//! séparé du séquestre : si ce service est compromis, quelqu'un peut créer, modifier ou désactiver
//! n'importe quel compte (voir docs/architecture.md, « Service accueil »).
//!
//! - Authentification : jeton d'accès Matrix de la personne, vérifié via `whoami` (comme le
//!   séquestre). Les routes d'admin vérifient en plus `attributes.admin` dans MAS.
//! - Invitation : jeton aléatoire (256 bits), stocké haché (SHA-256), à usage unique, expirant,
//!   annulable. Le jeton ne voyage jamais dans une URL de l'API (corps JSON) : il n'apparaît donc
//!   pas dans les journaux d'accès.
//! - Erreurs : JSON `{"error": "<code stable>"}`, sans texte d'interface.

pub mod bot;
pub mod escrow;
pub mod mas;
pub mod members;
pub mod store;

use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::Context;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64URL};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tower_http::{cors::CorsLayer, trace::TraceLayer};

use bot::Bot;
use escrow::EscrowClient;
use mas::{MasClient, MasError};
use store::{CancelOutcome, Invitation, InvitationStore, ReserveError};

/// Durée de validité d'une invitation : 7 jours.
pub const INVITE_TTL_SECS: i64 = 7 * 24 * 3600;
pub const MAX_USERNAME_LEN: usize = 64;
pub const MAX_PASSWORD_LEN: usize = 256;

pub struct AppState<S> {
    pub store: S,
    pub mas: MasClient,
    pub http: reqwest::Client,
    /// URL du homeserver, sans `/` final
    pub homeserver: String,
    /// Durée de validité des nouvelles invitations (7 jours, réglable pour les tests)
    pub invite_ttl_secs: i64,
    /// Compte robot et groupe commun (`None` : fonction désactivée, utile aux tests)
    pub bot: Option<Bot>,
    /// Séquestre (effacement des clés au départ d'un membre). `None` : effacements notés en base
    /// mais non exécutés (tests).
    pub escrow: Option<EscrowClient>,
}

/// Erreur d'API : statut HTTP + code stable en anglais.
#[derive(Debug)]
pub enum AppError {
    Api(StatusCode, &'static str),
    Internal(anyhow::Error),
}

impl AppError {
    pub const UNAUTHORIZED: Self = Self::Api(StatusCode::UNAUTHORIZED, "unauthorized");
    pub const FORBIDDEN: Self = Self::Api(StatusCode::FORBIDDEN, "forbidden");
    pub const INVALID_USERNAME: Self = Self::Api(StatusCode::BAD_REQUEST, "invalid_username");
    pub const USERNAME_TAKEN: Self = Self::Api(StatusCode::CONFLICT, "username_taken");
    pub const WEAK_PASSWORD: Self = Self::Api(StatusCode::BAD_REQUEST, "weak_password");
}

impl<E: Into<anyhow::Error>> From<E> for AppError {
    fn from(e: E) -> Self {
        AppError::Internal(e.into())
    }
}

impl From<ReserveError> for AppError {
    fn from(e: ReserveError) -> Self {
        match e {
            ReserveError::NotFound => Self::Api(StatusCode::NOT_FOUND, "invitation_not_found"),
            ReserveError::Used => Self::Api(StatusCode::GONE, "invitation_used"),
            ReserveError::Cancelled => Self::Api(StatusCode::GONE, "invitation_cancelled"),
            ReserveError::Expired => Self::Api(StatusCode::GONE, "invitation_expired"),
            // Une autre utilisation de la même invitation est en cours : pour la personne, c'est
            // comme si elle était déjà utilisée.
            ReserveError::InProgress => Self::Api(StatusCode::GONE, "invitation_used"),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code) = match self {
            AppError::Api(s, c) => (s, c),
            AppError::Internal(e) => {
                tracing::error!("{e:#}");
                (StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
            }
        };
        (status, Json(serde_json::json!({ "error": code }))).into_response()
    }
}

fn mas_error(e: MasError) -> AppError {
    match e {
        MasError::Status(s) => anyhow::anyhow!("MAS a répondu {s}").into(),
        MasError::Other(e) => AppError::Internal(e),
    }
}

pub(crate) fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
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

/// Jeton d'invitation : 32 octets du générateur cryptographique du système, en base64 URL.
pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    B64URL.encode(bytes)
}

pub fn hash_token(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

/// Identifiant (partie locale) : minuscules, chiffres, `.`, `_`, `-`, commence par une lettre ou un
/// chiffre. Plus strict que Matrix, pour ne jamais surprendre MAS ni Synapse.
pub fn valid_username(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_USERNAME_LEN
        && name.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
}

/// Partie locale d'un identifiant Matrix `@nom:serveur`.
fn localpart(user_id: &str) -> Option<&str> {
    user_id.strip_prefix('@')?.split_once(':').map(|(l, _)| l)
}

#[derive(Deserialize)]
struct Whoami {
    user_id: String,
}

/// Vérifie le jeton Matrix auprès du homeserver et renvoie l'identifiant de l'utilisateur.
async fn authenticate<S>(state: &AppState<S>, headers: &HeaderMap) -> Result<String, AppError> {
    let token = bearer_token(headers).ok_or(AppError::UNAUTHORIZED)?;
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
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(AppError::UNAUTHORIZED),
        s => Err(anyhow::anyhow!("whoami a répondu {s}").into()),
    }
}

/// Authentifie, puis vérifie dans MAS que la personne est admin. Renvoie son identifiant Matrix.
async fn require_admin<S>(state: &AppState<S>, headers: &HeaderMap) -> Result<String, AppError> {
    let user_id = authenticate(state, headers).await?;
    // Une partie locale hors de notre alphabet ne peut pas être un compte créé ici.
    let name = localpart(&user_id)
        .filter(|n| valid_username(n))
        .ok_or(AppError::FORBIDDEN)?;
    match state.mas.user_by_username(name).await.map_err(mas_error)? {
        Some(u) if u.admin => Ok(user_id),
        _ => Err(AppError::FORBIDDEN),
    }
}

#[derive(Serialize)]
struct CreatedInvitation {
    id: i64,
    /// Jeton en clair : renvoyé une seule fois, jamais relisible ensuite.
    token: String,
    created_at: i64,
    expires_at: i64,
}

#[derive(Serialize)]
struct InvitationSummary {
    id: i64,
    created_by: String,
    created_at: i64,
    expires_at: i64,
}

impl From<Invitation> for InvitationSummary {
    fn from(i: Invitation) -> Self {
        Self {
            id: i.id,
            created_by: i.created_by,
            created_at: i.created_at,
            expires_at: i.expires_at,
        }
    }
}

async fn create_invitation<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
) -> Result<(StatusCode, Json<CreatedInvitation>), AppError> {
    let admin = require_admin(&state, &headers).await?;
    let token = generate_token();
    let now = now_secs();
    let inv = state
        .store
        .create(
            &hash_token(&token),
            &admin,
            now,
            now + state.invite_ttl_secs,
        )
        .await?;
    tracing::info!(%admin, invitation = inv.id, "invitation créée");
    Ok((
        StatusCode::CREATED,
        Json(CreatedInvitation {
            id: inv.id,
            token,
            created_at: inv.created_at,
            expires_at: inv.expires_at,
        }),
    ))
}

async fn list_invitations<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, AppError> {
    require_admin(&state, &headers).await?;
    let list: Vec<InvitationSummary> = state
        .store
        .list_pending(now_secs())
        .await?
        .into_iter()
        .map(Into::into)
        .collect();
    Ok(Json(serde_json::json!({ "invitations": list })))
}

async fn cancel_invitation<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<StatusCode, AppError> {
    let admin = require_admin(&state, &headers).await?;
    match state.store.cancel(id, now_secs()).await? {
        CancelOutcome::NotFound => {
            Err(AppError::Api(StatusCode::NOT_FOUND, "invitation_not_found"))
        }
        CancelOutcome::Used => Err(AppError::Api(StatusCode::CONFLICT, "invitation_used")),
        CancelOutcome::Cancelled { pending_user_id } => {
            // Compte créé sans mot de passe par un essai refusé : on ne le laisse pas traîner.
            if let Some(uid) = pending_user_id
                && let Err(e) = state.mas.deactivate(&uid).await
            {
                tracing::warn!(
                    invitation = id,
                    "désactivation du compte en attente : {e:?}"
                );
            }
            tracing::info!(%admin, invitation = id, "invitation annulée");
            Ok(StatusCode::NO_CONTENT)
        }
    }
}

/// Identifiant Matrix du robot, public : le client n'accepte automatiquement que les invitations
/// de ce compte. 503 tant que le robot n'est pas en place.
async fn bot_info<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
) -> Result<Json<serde_json::Value>, AppError> {
    let user_id = state
        .bot
        .as_ref()
        .and_then(Bot::user_id)
        .ok_or(AppError::Api(
            StatusCode::SERVICE_UNAVAILABLE,
            "bot_unavailable",
        ))?;
    Ok(Json(serde_json::json!({ "user_id": user_id })))
}

#[derive(Deserialize)]
struct TokenBody {
    token: String,
}

async fn verify_invitation<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
    Json(body): Json<TokenBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let inv = state
        .store
        .check(&hash_token(&body.token), now_secs())
        .await?
        .map_err(AppError::from)?;
    Ok(Json(
        serde_json::json!({ "valid": true, "expires_at": inv.expires_at }),
    ))
}

#[derive(Deserialize)]
struct RedeemBody {
    token: String,
    username: String,
    password: String,
}

/// Crée le compte pour une invitation déjà réservée. Voir [`redeem_invitation`].
async fn provision<S: InvitationStore>(
    state: &AppState<S>,
    inv: &Invitation,
    username: &str,
    password: &str,
) -> Result<(), AppError> {
    let pending = inv
        .pending_user_id
        .clone()
        .zip(inv.pending_username.clone());

    // Reprise d'un essai précédent dont le mot de passe avait été refusé : le compte existe déjà
    // (sans mot de passe). Avec le même identifiant on le réutilise ; avec un autre, on crée le
    // nouveau compte d'abord et on n'abandonne l'ancien qu'ensuite (si le nouvel identifiant est
    // refusé, l'ancien reste utilisable).
    let (mut user_id, abandoned) = match pending {
        Some((id, name)) if name == username => (id, None),
        other => (
            create_account(state, inv.id, username).await?,
            other.map(|(id, _)| id),
        ),
    };
    if let Some(old_id) = abandoned
        && let Err(e) = state.mas.deactivate(&old_id).await
    {
        tracing::warn!(
            invitation = inv.id,
            "désactivation du compte abandonné : {e:?}"
        );
    }

    let mut result = state.mas.set_password(&user_id, password).await;
    // Le compte noté n'existe plus dans MAS : on le recrée une fois.
    if matches!(&result, Err(MasError::Status(StatusCode::NOT_FOUND))) {
        state.store.set_pending(inv.id, None).await?;
        user_id = create_account(state, inv.id, username).await?;
        result = state.mas.set_password(&user_id, password).await;
    }
    match result {
        Ok(()) => Ok(()),
        // Mot de passe refusé par MAS (complexité) : le compte reste noté sur l'invitation pour
        // que l'identifiant ne soit pas « pris » au prochain essai.
        Err(MasError::Status(StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY)) => {
            Err(AppError::WEAK_PASSWORD)
        }
        Err(e) => Err(mas_error(e)),
    }
}

/// Crée le compte dans MAS (sans mot de passe) et le note sur l'invitation.
async fn create_account<S: InvitationStore>(
    state: &AppState<S>,
    invitation_id: i64,
    username: &str,
) -> Result<String, AppError> {
    let user_id = match state.mas.create_user(username).await {
        Ok(id) => id,
        Err(MasError::Status(StatusCode::CONFLICT)) => return Err(AppError::USERNAME_TAKEN),
        Err(MasError::Status(StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY)) => {
            return Err(AppError::INVALID_USERNAME);
        }
        Err(e) => return Err(mas_error(e)),
    };
    state
        .store
        .set_pending(invitation_id, Some((&user_id, username)))
        .await?;
    Ok(user_id)
}

/// Utilise une invitation : crée le compte et marque l'invitation utilisée.
///
/// Atomicité : l'invitation est d'abord **réservée** par un `UPDATE` conditionnel (un seul appel
/// concurrent gagne, les autres reçoivent `invitation_used`) AVANT tout appel à MAS. Si la
/// création échoue, la réservation est libérée pour que la personne puisse corriger et réessayer.
///
/// Mot de passe refusé : MAS n'offre pas de « test à blanc », et `set-password` ne vient qu'après
/// la création du compte. Le compte est donc noté sur l'invitation (`pending_*`) sans être
/// désactivé : sans mot de passe il ne peut pas se connecter, et le prochain essai avec le même
/// identifiant le reprend au lieu de répondre « identifiant pris ». Avec un autre identifiant, il
/// est désactivé ; à l'annulation de l'invitation aussi.
async fn redeem_invitation<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
    Json(body): Json<RedeemBody>,
) -> Result<(StatusCode, Json<serde_json::Value>), AppError> {
    if !valid_username(&body.username) {
        return Err(AppError::INVALID_USERNAME);
    }
    if body.password.is_empty() || body.password.len() > MAX_PASSWORD_LEN {
        return Err(AppError::WEAK_PASSWORD);
    }
    let now = now_secs();
    let inv = state
        .store
        .reserve(&hash_token(&body.token), now)
        .await?
        .map_err(AppError::from)?;

    match provision(&state, &inv, &body.username, &body.password).await {
        Ok(()) => {
            state
                .store
                .complete(inv.id, now_secs(), &body.username)
                .await?;
            tracing::info!(invitation = inv.id, username = %body.username, "compte créé");
            // Un échec n'est jamais une erreur d'inscription : le robot journalise et reprendra.
            if let Some(bot) = &state.bot {
                bot.welcome(&state, &body.username).await;
            }
            Ok((
                StatusCode::CREATED,
                Json(serde_json::json!({ "username": body.username })),
            ))
        }
        Err(e) => {
            if let Err(release_err) = state.store.release(inv.id).await {
                tracing::error!(
                    invitation = inv.id,
                    "libération impossible : {release_err:#}"
                );
            }
            Err(e)
        }
    }
}

pub fn router<S: InvitationStore>(
    state: Arc<AppState<S>>,
    allowed_origins: Vec<HeaderValue>,
) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_methods([Method::GET, Method::POST, Method::DELETE])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);

    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route(
            "/v1/invitations",
            post(create_invitation::<S>).get(list_invitations::<S>),
        )
        .route("/v1/bot", get(bot_info::<S>))
        .route("/v1/members", get(members::list_members::<S>))
        .route(
            "/v1/members/{username}",
            delete(members::remove_member::<S>),
        )
        .route("/v1/invitations/{id}", delete(cancel_invitation::<S>))
        .route("/v1/invitations/verify", post(verify_invitation::<S>))
        .route("/v1/invitations/redeem", post(redeem_invitation::<S>))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearer_token_parsing() {
        let mut h = HeaderMap::new();
        h.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer abc"),
        );
        assert_eq!(bearer_token(&h), Some("abc"));
        h.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer "));
        assert_eq!(bearer_token(&h), None);
        h.insert(header::AUTHORIZATION, HeaderValue::from_static("Basic abc"));
        assert_eq!(bearer_token(&h), None);
        assert_eq!(bearer_token(&HeaderMap::new()), None);
    }

    #[test]
    fn username_rules() {
        for ok in ["marie", "marie.dupont", "m-d_2", "7up", &"a".repeat(64)] {
            assert!(valid_username(ok), "{ok}");
        }
        for bad in [
            "",
            "Marie",
            "marie dupont",
            "-marie",
            ".x",
            "a:b",
            "a/b",
            "é",
            &"a".repeat(65),
        ] {
            assert!(!valid_username(bad), "{bad}");
        }
    }

    #[test]
    fn tokens_are_long_unique_and_hashed() {
        let (a, b) = (generate_token(), generate_token());
        assert_ne!(a, b);
        assert!(a.len() >= 43, "256 bits en base64 URL");
        assert_eq!(hash_token(&a).len(), 32);
        assert_ne!(hash_token(&a), hash_token(&b));
        assert_ne!(hash_token(&a), a.as_bytes());
    }

    #[test]
    fn localpart_parsing() {
        assert_eq!(localpart("@alice:localhost"), Some("alice"));
        assert_eq!(localpart("alice"), None);
        assert_eq!(localpart("@alice"), None);
    }
}
