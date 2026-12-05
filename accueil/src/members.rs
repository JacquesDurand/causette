//! Membres de l'organisation : liste et départ (routes admin, issue #14).
//!
//! Départ = `deactivate` dans MAS (sessions révoquées, la personne quitte ses groupes côté Synapse),
//! puis effacement de son entrée au séquestre. Les deux appels sont dans cet ordre : une entrée
//! n'est jamais effacée pour un compte encore actif. Si l'effacement échoue, il est noté en base et
//! repris périodiquement (comme les invitations au groupe commun en attente).
//!
//! Journaux : identifiants et codes de statut seulement, jamais de jeton, de clé ni de secret.

use std::{sync::Arc, time::Duration};

use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use futures_util::{StreamExt, stream};
use reqwest::{StatusCode as HttpStatus, Url};
use serde::Serialize;

use crate::{
    AppError, AppState, bearer_token, localpart, mas_error, now_secs, require_admin,
    store::InvitationStore, valid_username,
};

const PROFILE_TIMEOUT: Duration = Duration::from_secs(5);
/// Appels de profil individuels simultanés au plus (repli, voir `list_members`).
const PROFILE_CONCURRENCY: usize = 4;

impl AppError {
    pub const CANNOT_REMOVE_SELF: Self = Self::Api(StatusCode::CONFLICT, "cannot_remove_self");
    pub const CANNOT_REMOVE_BOT: Self = Self::Api(StatusCode::CONFLICT, "cannot_remove_bot");
    pub const MEMBER_NOT_FOUND: Self = Self::Api(StatusCode::NOT_FOUND, "member_not_found");
}

#[derive(Serialize)]
struct Member {
    /// Identifiant Matrix complet (`@nom:serveur`)
    user_id: String,
    username: String,
    /// Nom affiché ; à défaut, l'identifiant
    display_name: String,
    admin: bool,
}

/// Partie « serveur » de l'identifiant Matrix de l'admin (`@nom:serveur`).
fn server_name(user_id: &str) -> Option<&str> {
    user_id.split_once(':').map(|(_, s)| s)
}

/// Nom affiché d'un profil Matrix, avec le jeton de l'admin qui demande la liste (aucun droit en
/// plus). Toute erreur donne `None` : la liste retombe sur l'identifiant.
async fn display_name<S>(state: &AppState<S>, token: &str, user_id: &str) -> Option<String> {
    let mut url = Url::parse(&state.homeserver).ok()?;
    url.path_segments_mut().ok()?.pop_if_empty().extend([
        "_matrix",
        "client",
        "v3",
        "profile",
        user_id,
        "displayname",
    ]);
    let resp = state
        .http
        .get(url)
        .bearer_auth(token)
        .timeout(PROFILE_TIMEOUT)
        .send()
        .await
        .ok()?;
    if resp.status() != HttpStatus::OK {
        return None;
    }
    let body: serde_json::Value = resp.json().await.ok()?;
    body["displayname"]
        .as_str()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(str::to_owned)
}

/// `GET /v1/members` : membres actifs de l'organisation, sans le robot.
pub async fn list_members<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, AppError> {
    let admin = require_admin(&state, &headers).await?;
    let token = bearer_token(&headers).ok_or(AppError::UNAUTHORIZED)?;
    let server = server_name(&admin).ok_or(AppError::FORBIDDEN)?;
    let bot_name = state.bot.as_ref().map(|b| b.config().username.clone());

    let users = state.mas.list_active_users().await.map_err(mas_error)?;
    let mut members: Vec<Member> = users
        .into_iter()
        .filter(|u| Some(&u.username) != bot_name.as_ref())
        .map(|u| Member {
            user_id: format!("@{}:{server}", u.username),
            display_name: String::new(),
            username: u.username,
            admin: u.admin,
        })
        .collect();

    // Noms : un seul appel au groupe commun (jeton du robot, issue #97) ; le groupe ne sert qu'aux
    // noms, la liste vient de MAS. Les absents (ou tout le monde si le robot est indisponible) sont
    // lus un à un avec le jeton de l'admin, quelques-uns à la fois.
    let mut names = match &state.bot {
        Some(bot) => bot.joined_display_names(&state).await.unwrap_or_default(),
        None => Default::default(),
    };
    for m in &mut members {
        if let Some(n) = names.remove(&m.user_id) {
            m.display_name = n;
        }
    }
    let missing: Vec<usize> = (0..members.len())
        .filter(|&i| members[i].display_name.is_empty())
        .collect();
    let fetched: Vec<(usize, Option<String>)> = stream::iter(missing)
        .map(|i| {
            let user_id = members[i].user_id.clone();
            let state = &state;
            async move { (i, display_name(state, token, &user_id).await) }
        })
        .buffer_unordered(PROFILE_CONCURRENCY)
        .collect()
        .await;
    for (i, name) in fetched {
        if let Some(n) = name {
            members[i].display_name = n;
        }
    }
    // Dernier recours : l'identifiant.
    for m in &mut members {
        if m.display_name.is_empty() {
            m.display_name = m.username.clone();
        }
    }
    members.sort_by_cached_key(|m| (m.display_name.to_lowercase(), m.username.clone()));
    Ok(Json(serde_json::json!({ "members": members })))
}

/// `DELETE /v1/members/{username}` : retire quelqu'un de l'association. Idempotent.
pub async fn remove_member<S: InvitationStore>(
    State(state): State<Arc<AppState<S>>>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Result<StatusCode, AppError> {
    let admin = require_admin(&state, &headers).await?;
    if !valid_username(&username) {
        return Err(AppError::INVALID_USERNAME);
    }
    if localpart(&admin) == Some(username.as_str()) {
        return Err(AppError::CANNOT_REMOVE_SELF);
    }
    if state
        .bot
        .as_ref()
        .is_some_and(|b| b.config().username == username)
    {
        return Err(AppError::CANNOT_REMOVE_BOT);
    }
    let server = server_name(&admin).ok_or(AppError::FORBIDDEN)?;
    let user_id = format!("@{username}:{server}");

    let user = state
        .mas
        .user_by_username(&username)
        .await
        .map_err(mas_error)?
        .ok_or(AppError::MEMBER_NOT_FOUND)?;
    // Déjà désactivé : MAS répond succès, on poursuit (reprise d'un retrait interrompu).
    state.mas.deactivate(&user.id).await.map_err(mas_error)?;
    tracing::info!(%admin, member = %user_id, "membre retiré de l'association");

    // Le compte n'existe plus : plus de reprise d'invitation au groupe commun pour lui.
    state.store.remove_group_invite(&username).await?;
    // Compte désactivé : l'entrée au séquestre doit disparaître, maintenant ou à la reprise.
    state.store.add_escrow_erasure(&user_id, now_secs()).await?;
    flush_erasures(&state).await;
    Ok(StatusCode::NO_CONTENT)
}

/// Reprise : efface au séquestre les entrées des personnes retirées. N'échoue jamais ; ce qui
/// échoue reste noté et sera repris.
pub async fn flush_erasures<S: InvitationStore>(state: &AppState<S>) {
    let pending = match state.store.escrow_erasures().await {
        Ok(p) => p,
        Err(e) => {
            tracing::error!("lecture des effacements en attente impossible : {e:#}");
            return;
        }
    };
    if pending.is_empty() {
        return;
    }
    let Some(escrow) = &state.escrow else {
        tracing::warn!(
            count = pending.len(),
            "séquestre non configuré : effacements en attente"
        );
        return;
    };
    for user_id in pending {
        match escrow.delete_key(&user_id).await {
            Ok(()) => {
                if let Err(e) = state.store.remove_escrow_erasure(&user_id).await {
                    tracing::error!(%user_id, "effacement fait mais note non retirée : {e:#}");
                } else {
                    tracing::info!(%user_id, "entrée du séquestre effacée");
                }
            }
            Err(e) => {
                tracing::warn!(%user_id, "effacement au séquestre à reprendre plus tard : {e:#}");
            }
        }
    }
}
