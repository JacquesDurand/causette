//! Compte robot « Causette » et groupe commun de l'organisation (docs/architecture.md §11).
//!
//! - Le robot est un compte MAS sans mot de passe, créé au démarrage s'il n'existe pas. Il agit dans
//!   Matrix avec une **session personnelle** MAS (`/api/admin/v1/personal-sessions`) : jeton de courte
//!   durée, renouvelé par `regenerate` (ou nouvelle session si MAS l'a révoquée).
//! - Le jeton ne vit qu'en mémoire : la base ne garde que l'identifiant de la session (non secret).
//!   Rien n'est chiffré au repos, puisqu'il n'y a rien de secret à stocker. Jamais journalisé.
//! - Le robot n'a pas de chiffrement : il crée le groupe (chiffré, historique `shared`) et invite, mais
//!   n'envoie aucun message et ne partage aucune clé.
//! - Toutes les opérations sont sérialisées par un verrou : `regenerate` invalide l'ancien jeton, deux
//!   renouvellements simultanés se marcheraient dessus.

use std::{collections::HashMap, sync::RwLock, time::Duration};

use anyhow::{Context, bail};
use reqwest::{Method, StatusCode, Url};
use serde::Deserialize;
use tokio::sync::Mutex;

use crate::{
    AppState,
    mas::MasError,
    store::{GroupRecord, InvitationStore, RobotRecord},
};

/// Identifiant d'appareil du robot, dans la portée de la session personnelle.
const DEVICE_ID: &str = "CAUSETTEBOT";
const SESSION_NAME: &str = "Causette (service accueil)";
/// Durée de vie du jeton du robot : court, renouvelé à la demande.
const TOKEN_TTL_SECS: u32 = 3600;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug)]
pub struct BotConfig {
    /// Partie locale de l'identifiant du robot.
    pub username: String,
    pub display_name: String,
    /// Nom du groupe commun.
    pub group_name: String,
}

impl Default for BotConfig {
    fn default() -> Self {
        Self {
            username: "causette".into(),
            display_name: "Causette".into(),
            group_name: "Toute l'association".into(),
        }
    }
}

#[derive(Default)]
struct Session {
    /// Jeton Matrix du robot (secret, mémoire seulement).
    token: Option<String>,
    /// `@causette:serveur`
    user_id: Option<String>,
    /// Salon du groupe commun, une fois la mise en place terminée.
    room_id: Option<String>,
}

pub struct Bot {
    cfg: BotConfig,
    session: Mutex<Session>,
    /// Identifiant Matrix du robot, publié par la route `/v1/bot` une fois connu.
    public_user_id: RwLock<Option<String>>,
}

#[derive(Deserialize)]
struct Whoami {
    user_id: String,
}

#[derive(Deserialize)]
struct CreatedRoom {
    room_id: String,
}

/// Réponse d'un appel Matrix : statut et, si présent, `errcode`.
struct Reply {
    status: StatusCode,
    body: serde_json::Value,
}

impl Reply {
    fn errcode(&self) -> &str {
        self.body["errcode"].as_str().unwrap_or("")
    }

    fn require_ok(self, what: &str) -> anyhow::Result<serde_json::Value> {
        if self.status.is_success() {
            Ok(self.body)
        } else {
            // Statut et code d'erreur seulement : pas de corps de réponse dans les journaux.
            bail!(
                "{what} : le homeserver a répondu {} {}",
                self.status,
                self.errcode()
            )
        }
    }
}

impl Bot {
    pub fn new(cfg: BotConfig) -> Self {
        Self {
            cfg,
            session: Mutex::new(Session::default()),
            public_user_id: RwLock::new(None),
        }
    }

    pub fn config(&self) -> &BotConfig {
        &self.cfg
    }

    /// Identifiant Matrix du robot, `None` tant que la mise en place n'a pas réussi.
    pub fn user_id(&self) -> Option<String> {
        self.public_user_id.read().unwrap().clone()
    }

    fn scope() -> String {
        format!("urn:matrix:client:api:* urn:matrix:client:device:{DEVICE_ID}")
    }

    /// Noms affichés des membres du groupe commun (`@nom:serveur` -> nom), en un seul appel
    /// `joined_members` avec le jeton du robot (renouvelé sur 401 comme pour les autres appels).
    /// `None` si le robot ou le groupe ne sont pas prêts, ou si l'appel échoue : l'appelant se replie
    /// alors sur les profils individuels. Les noms vides sont ignorés.
    pub async fn joined_display_names<S: InvitationStore>(
        &self,
        state: &AppState<S>,
    ) -> Option<HashMap<String, String>> {
        let mut session = self.session.lock().await;
        let room_id = session.room_id.clone()?;
        let reply = match self
            .call(
                &mut session,
                state,
                Method::GET,
                &["rooms", &room_id, "joined_members"],
                None,
            )
            .await
        {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!("lecture des membres du groupe commun impossible : {e:#}");
                return None;
            }
        };
        let body = reply
            .require_ok("membres du groupe commun")
            .inspect_err(|e| tracing::warn!("{e:#}"))
            .ok()?;
        let joined = body["joined"].as_object()?;
        Some(
            joined
                .iter()
                .filter_map(|(user_id, m)| {
                    let name = m["display_name"].as_str()?.trim();
                    (!name.is_empty()).then(|| (user_id.clone(), name.to_owned()))
                })
                .collect(),
        )
    }

    /// Crée le compte robot, sa session, son nom affiché, puis le groupe commun (ou le renomme).
    /// Idempotent ; échoue si MAS ou le homeserver ne répondent pas (le service réessaie plus tard).
    pub async fn setup<S: InvitationStore>(&self, state: &AppState<S>) -> anyhow::Result<()> {
        let mut session = self.session.lock().await;
        self.setup_locked(&mut session, state).await
    }

    async fn setup_locked<S: InvitationStore>(
        &self,
        session: &mut Session,
        state: &AppState<S>,
    ) -> anyhow::Result<()> {
        // 1. Compte MAS du robot.
        let mas_user_id = match state.mas.user_by_username(&self.cfg.username).await {
            Ok(Some(u)) => u.id,
            Ok(None) => match state.mas.create_user(&self.cfg.username).await {
                Ok(id) => id,
                // Créé entre-temps par un autre démarrage : on le relit.
                Err(MasError::Status(StatusCode::CONFLICT)) => {
                    state
                        .mas
                        .user_by_username(&self.cfg.username)
                        .await
                        .map_err(mas_err)?
                        .context("le compte du robot a disparu")?
                        .id
                }
                Err(e) => return Err(mas_err(e)),
            },
            Err(e) => return Err(mas_err(e)),
        };

        // 2. Session personnelle : celle de la base si elle est pour ce compte, sinon une neuve.
        match state.store.robot().await? {
            Some(r) if r.mas_user_id == mas_user_id => {
                if session.token.is_none() {
                    self.refresh_token(session, state).await?;
                }
            }
            _ => self.new_session(session, state, &mas_user_id).await?,
        }

        // 3. Identité Matrix et nom affiché.
        let who = self
            .call(session, state, Method::GET, &["account", "whoami"], None)
            .await?
            .require_ok("whoami du robot")?;
        let user_id = serde_json::from_value::<Whoami>(who)
            .context("réponse whoami du robot")?
            .user_id;
        session.user_id = Some(user_id.clone());
        *self.public_user_id.write().unwrap() = Some(user_id.clone());
        self.call(
            session,
            state,
            Method::PUT,
            &["profile", &user_id, "displayname"],
            Some(serde_json::json!({ "displayname": self.cfg.display_name })),
        )
        .await?
        .require_ok("nom affiché du robot")?;

        // 4. Groupe commun.
        let room_id = self.ensure_group(session, state).await?;
        session.room_id = Some(room_id);
        Ok(())
    }

    async fn new_session<S: InvitationStore>(
        &self,
        session: &mut Session,
        state: &AppState<S>,
        mas_user_id: &str,
    ) -> anyhow::Result<()> {
        let created = state
            .mas
            .create_personal_session(mas_user_id, SESSION_NAME, &Self::scope(), TOKEN_TTL_SECS)
            .await
            .map_err(mas_err)?;
        state
            .store
            .set_robot(&RobotRecord {
                mas_user_id: mas_user_id.to_owned(),
                session_id: created.id,
            })
            .await?;
        session.token = Some(created.access_token);
        Ok(())
    }

    /// Nouveau jeton pour la session connue ; une session révoquée ou disparue est recréée.
    async fn refresh_token<S: InvitationStore>(
        &self,
        session: &mut Session,
        state: &AppState<S>,
    ) -> anyhow::Result<()> {
        let robot = state
            .store
            .robot()
            .await?
            .context("compte robot non initialisé")?;
        match state
            .mas
            .regenerate_personal_session(&robot.session_id, TOKEN_TTL_SECS)
            .await
        {
            Ok(s) => {
                session.token = Some(s.access_token);
                Ok(())
            }
            Err(MasError::Status(StatusCode::UNPROCESSABLE_ENTITY | StatusCode::NOT_FOUND)) => {
                tracing::warn!("session du robot révoquée ou disparue : nouvelle session");
                self.new_session(session, state, &robot.mas_user_id).await
            }
            Err(e) => Err(mas_err(e)),
        }
    }

    /// Appel de l'API client Matrix avec le jeton du robot. Un 401 (jeton expiré) provoque un
    /// renouvellement puis un seul nouvel essai.
    async fn call<S: InvitationStore>(
        &self,
        session: &mut Session,
        state: &AppState<S>,
        method: Method,
        segments: &[&str],
        body: Option<serde_json::Value>,
    ) -> anyhow::Result<Reply> {
        let mut url = Url::parse(&state.homeserver).context("URL du homeserver")?;
        url.path_segments_mut()
            .map_err(|()| anyhow::anyhow!("URL du homeserver invalide"))?
            .pop_if_empty()
            .extend(["_matrix", "client", "v3"])
            .extend(segments);

        for attempt in 0..2 {
            let token = match &session.token {
                Some(t) => t.clone(),
                None => {
                    self.refresh_token(session, state).await?;
                    session.token.clone().context("jeton du robot absent")?
                }
            };
            let mut req = state
                .http
                .request(method.clone(), url.clone())
                .bearer_auth(token)
                .timeout(REQUEST_TIMEOUT);
            if let Some(b) = &body {
                req = req.json(b);
            }
            let resp = req.send().await.context("appel du homeserver")?;
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                session.token = None;
                continue;
            }
            let status = resp.status();
            let body = resp.json().await.unwrap_or(serde_json::Value::Null);
            return Ok(Reply { status, body });
        }
        unreachable!("la boucle rend toujours une réponse à la 2e tentative")
    }

    /// Crée le groupe s'il n'existe pas en base ; le renomme si le nom configuré a changé.
    async fn ensure_group<S: InvitationStore>(
        &self,
        session: &mut Session,
        state: &AppState<S>,
    ) -> anyhow::Result<String> {
        let name = &self.cfg.group_name;
        match state.store.group().await? {
            None => {
                let body = serde_json::json!({
                    "name": name,
                    "preset": "private_chat",
                    "initial_state": [
                        { "type": "m.room.encryption", "state_key": "",
                          "content": { "algorithm": "m.megolm.v1.aes-sha2" } },
                        // Les nouveaux arrivants peuvent lire l'historique (rattrapage, #65).
                        { "type": "m.room.history_visibility", "state_key": "",
                          "content": { "history_visibility": "shared" } },
                    ],
                });
                let created = self
                    .call(session, state, Method::POST, &["createRoom"], Some(body))
                    .await?
                    .require_ok("création du groupe commun")?;
                let room_id = serde_json::from_value::<CreatedRoom>(created)
                    .context("réponse createRoom")?
                    .room_id;
                state
                    .store
                    .set_group(&GroupRecord {
                        room_id: room_id.clone(),
                        name: name.clone(),
                    })
                    .await?;
                tracing::info!("groupe commun créé");
                Ok(room_id)
            }
            Some(g) => {
                if g.name != *name {
                    self.call(
                        session,
                        state,
                        Method::PUT,
                        &["rooms", &g.room_id, "state", "m.room.name"],
                        Some(serde_json::json!({ "name": name })),
                    )
                    .await?
                    .require_ok("renommage du groupe commun")?;
                    state
                        .store
                        .set_group(&GroupRecord {
                            room_id: g.room_id.clone(),
                            name: name.clone(),
                        })
                        .await?;
                    tracing::info!("groupe commun renommé");
                }
                Ok(g.room_id)
            }
        }
    }

    /// Note la personne à inviter dans le groupe commun puis tente l'invitation (avec reprise des
    /// invitations restées en attente). N'échoue jamais : l'inscription ne dépend pas de cette étape,
    /// l'échec est journalisé et la personne reste en attente pour la prochaine reprise.
    pub async fn welcome<S: InvitationStore>(&self, state: &AppState<S>, username: &str) {
        if let Err(e) = state
            .store
            .add_group_invite(username, crate::now_secs())
            .await
        {
            tracing::error!("note de l'invitation au groupe commun impossible : {e:#}");
            return;
        }
        self.flush(state).await;
    }

    /// Reprise : invite toutes les personnes en attente (et met en place le robot s'il ne l'est pas).
    pub async fn flush<S: InvitationStore>(&self, state: &AppState<S>) {
        if let Err(e) = self.try_flush(state).await {
            tracing::warn!("invitations au groupe commun non terminées : {e:#}");
        }
    }

    async fn try_flush<S: InvitationStore>(&self, state: &AppState<S>) -> anyhow::Result<()> {
        let pending = state.store.group_invites().await?;
        if pending.is_empty() {
            return Ok(());
        }
        let mut session = self.session.lock().await;
        if session.room_id.is_none() {
            self.setup_locked(&mut session, state).await?;
        }
        let room_id = session.room_id.clone().context("groupe commun absent")?;
        let server = session
            .user_id
            .as_deref()
            .and_then(|u| u.split_once(':'))
            .map(|(_, s)| s.to_owned())
            .context("serveur du robot inconnu")?;
        let mut failed = 0;
        for username in pending {
            let user_id = format!("@{username}:{server}");
            let reply = self
                .call(
                    &mut session,
                    state,
                    Method::POST,
                    &["rooms", &room_id, "invite"],
                    Some(serde_json::json!({ "user_id": user_id })),
                )
                .await;
            match reply {
                Ok(r) if r.status.is_success() => {}
                // Déjà membre : l'objectif est atteint.
                Ok(r)
                    if r.status == StatusCode::FORBIDDEN
                        && r.body["error"]
                            .as_str()
                            .is_some_and(|m| m.contains("already in the room")) => {}
                Ok(r) => {
                    failed += 1;
                    tracing::warn!(
                        "invitation au groupe commun refusée : {} {}",
                        r.status,
                        r.errcode()
                    );
                    continue;
                }
                Err(e) => {
                    failed += 1;
                    tracing::warn!("invitation au groupe commun impossible : {e:#}");
                    continue;
                }
            }
            state.store.remove_group_invite(&username).await?;
        }
        if failed > 0 {
            bail!("{failed} invitation(s) à reprendre plus tard");
        }
        Ok(())
    }

    /// Tâche périodique : met en place le robot si ce n'est pas fait, puis reprend les invitations.
    pub async fn maintain<S: InvitationStore>(&self, state: &AppState<S>) {
        let ready = self.session.lock().await.room_id.is_some();
        if !ready && let Err(e) = self.setup(state).await {
            tracing::warn!("mise en place du robot et du groupe commun impossible : {e:#}");
            return;
        }
        self.flush(state).await;
    }
}

fn mas_err(e: MasError) -> anyhow::Error {
    match e {
        MasError::Status(s) => anyhow::anyhow!("MAS a répondu {s}"),
        MasError::Other(e) => e,
    }
}
