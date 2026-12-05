//! Tests de l'API HTTP avec un stockage en mémoire, un faux homeserver (whoami) et un faux MAS
//! (point de jeton + API d'administration).

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use accueil::{
    AppState, INVITE_TTL_SECS,
    bot::{Bot, BotConfig},
    escrow::EscrowClient,
    mas::MasClient,
    router,
    store::{InvitationStore, MemoryInvitationStore},
};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Method, Request, StatusCode, header},
    routing::{get, post},
};
use http_body_util::BodyExt;
use tower::ServiceExt;

const CLIENT_ID: &str = "01TESTCLIENT";
const CLIENT_SECRET: &str = "s3cret";

/// Salon créé par le robot sur le faux homeserver.
#[derive(Clone, Debug, Default)]
struct FakeRoom {
    id: String,
    name: String,
    encrypted: bool,
    history: String,
    preset: String,
}

/// Faux homeserver : `token-<nom>` → `@<nom>:localhost`, `token-down` → 500, le reste → 401.
/// Le jeton du robot (émis par le faux MAS) → `@causette:localhost`, avec la création de salon,
/// le renommage, le nom affiché et les invitations.
#[derive(Default)]
struct FakeHs {
    mas: Arc<FakeMas>,
    rooms: Mutex<Vec<FakeRoom>>,
    invites: Mutex<Vec<(String, String)>>,
    displayname: Mutex<Option<String>>,
    /// Les invitations échouent (500) tant que c'est vrai
    fail_invites: AtomicBool,
    /// Personnes déjà dans le salon (l'invitation répond 403 « already in the room »)
    members: Mutex<Vec<String>>,
    /// Noms affichés des profils (`@nom:serveur` -> nom)
    names: Mutex<HashMap<String, String>>,
    /// Noms affichés des membres du salon (`joined_members`, #97)
    joined: Mutex<HashMap<String, String>>,
    /// `joined_members` répond 500 tant que c'est vrai
    fail_joined: AtomicBool,
    /// Les profils répondent 429 tant que c'est vrai
    profile_429: AtomicBool,
    joined_calls: AtomicUsize,
    profile_calls: AtomicUsize,
}

impl FakeHs {
    fn is_bot(&self, headers: &HeaderMap) -> bool {
        let token = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "));
        token.is_some() && token == self.mas.bot_token.lock().unwrap().as_deref()
    }
}

async fn spawn_fake_homeserver(mas: Arc<FakeMas>) -> (String, Arc<FakeHs>) {
    async fn whoami(
        State(hs): State<Arc<FakeHs>>,
        headers: HeaderMap,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        if hs.is_bot(&headers) {
            return Ok(Json(
                serde_json::json!({ "user_id": "@causette:localhost", "device_id": "CAUSETTEBOT" }),
            ));
        }
        let token = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer token-"))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        match token {
            "down" => Err(StatusCode::INTERNAL_SERVER_ERROR),
            "revoked" => Err(StatusCode::UNAUTHORIZED),
            name => Ok(Json(
                serde_json::json!({ "user_id": format!("@{name}:localhost"), "device_id": "DEV" }),
            )),
        }
    }

    fn bot_only(hs: &FakeHs, headers: &HeaderMap) -> Result<(), StatusCode> {
        if hs.is_bot(headers) {
            Ok(())
        } else {
            Err(StatusCode::UNAUTHORIZED)
        }
    }

    async fn set_displayname(
        State(hs): State<Arc<FakeHs>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        bot_only(&hs, &headers)?;
        *hs.displayname.lock().unwrap() = body["displayname"].as_str().map(Into::into);
        Ok(Json(serde_json::json!({})))
    }

    async fn create_room(
        State(hs): State<Arc<FakeHs>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        bot_only(&hs, &headers)?;
        let state = body["initial_state"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let find = |t: &str| state.iter().find(|e| e["type"] == t).cloned();
        let mut rooms = hs.rooms.lock().unwrap();
        let room = FakeRoom {
            id: format!("!room{}:localhost", rooms.len() + 1),
            name: body["name"].as_str().unwrap().into(),
            encrypted: find("m.room.encryption")
                .is_some_and(|e| e["content"]["algorithm"] == "m.megolm.v1.aes-sha2"),
            history: find("m.room.history_visibility")
                .and_then(|e| e["content"]["history_visibility"].as_str().map(Into::into))
                .unwrap_or_default(),
            preset: body["preset"].as_str().unwrap_or_default().into(),
        };
        let id = room.id.clone();
        rooms.push(room);
        Ok(Json(serde_json::json!({ "room_id": id })))
    }

    async fn rename_room(
        State(hs): State<Arc<FakeHs>>,
        headers: HeaderMap,
        Path(room): Path<String>,
        Json(body): Json<serde_json::Value>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        bot_only(&hs, &headers)?;
        let mut rooms = hs.rooms.lock().unwrap();
        let r = rooms
            .iter_mut()
            .find(|r| r.id == room)
            .ok_or(StatusCode::NOT_FOUND)?;
        r.name = body["name"].as_str().unwrap().into();
        Ok(Json(serde_json::json!({ "event_id": "$e" })))
    }

    async fn invite(
        State(hs): State<Arc<FakeHs>>,
        headers: HeaderMap,
        Path(room): Path<String>,
        Json(body): Json<serde_json::Value>,
    ) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
        let err = |s| (s, Json(serde_json::json!({ "errcode": "M_UNKNOWN" })));
        bot_only(&hs, &headers).map_err(err)?;
        let user = body["user_id"].as_str().unwrap().to_owned();
        if hs.fail_invites.load(Ordering::SeqCst) {
            return Err(err(StatusCode::INTERNAL_SERVER_ERROR));
        }
        if hs.members.lock().unwrap().contains(&user) {
            return Err((
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "errcode": "M_FORBIDDEN", "error": format!("{user} is already in the room.")
                })),
            ));
        }
        hs.invites.lock().unwrap().push((room, user));
        Ok(Json(serde_json::json!({})))
    }

    async fn get_displayname(
        State(hs): State<Arc<FakeHs>>,
        headers: HeaderMap,
        Path(user): Path<String>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        hs.profile_calls.fetch_add(1, Ordering::SeqCst);
        if hs.profile_429.load(Ordering::SeqCst) {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        // profil lu avec un jeton valide (ici : celui d'un admin « token-<nom> »)
        if headers.get(header::AUTHORIZATION).is_none() {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let name = hs.names.lock().unwrap().get(&user).cloned();
        name.map(|n| Json(serde_json::json!({ "displayname": n })))
            .ok_or(StatusCode::NOT_FOUND)
    }

    async fn joined_members(
        State(hs): State<Arc<FakeHs>>,
        headers: HeaderMap,
        Path(room): Path<String>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        bot_only(&hs, &headers)?;
        hs.joined_calls.fetch_add(1, Ordering::SeqCst);
        if hs.fail_joined.load(Ordering::SeqCst) {
            return Err(StatusCode::INTERNAL_SERVER_ERROR);
        }
        if !hs.rooms.lock().unwrap().iter().any(|r| r.id == room) {
            return Err(StatusCode::FORBIDDEN);
        }
        let joined: serde_json::Map<String, serde_json::Value> = hs
            .joined
            .lock()
            .unwrap()
            .iter()
            .map(|(u, n)| (u.clone(), serde_json::json!({ "display_name": n })))
            .collect();
        Ok(Json(serde_json::json!({ "joined": joined })))
    }

    let hs = Arc::new(FakeHs {
        mas,
        ..Default::default()
    });
    let app = Router::new()
        .route("/_matrix/client/v3/account/whoami", get(whoami))
        .route(
            "/_matrix/client/v3/profile/{user}/displayname",
            axum::routing::put(set_displayname).get(get_displayname),
        )
        .route("/_matrix/client/v3/createRoom", post(create_room))
        .route(
            "/_matrix/client/v3/rooms/{room}/state/m.room.name",
            axum::routing::put(rename_room),
        )
        .route("/_matrix/client/v3/rooms/{room}/invite", post(invite))
        .route(
            "/_matrix/client/v3/rooms/{room}/joined_members",
            get(joined_members),
        )
        .with_state(hs.clone());
    (serve(app).await, hs)
}

async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

#[derive(Clone, Debug)]
struct FakeUser {
    id: String,
    admin: bool,
    password: Option<String>,
    active: bool,
    locked: bool,
}

/// Faux MAS. Règles : « taken » est déjà pris (409), « badname » est refusé (400),
/// le mot de passe « weak » est refusé (400).
#[derive(Default)]
struct FakeMas {
    token_calls: AtomicUsize,
    create_calls: AtomicUsize,
    /// Durée de vie annoncée des jetons, en secondes
    expires_in: Mutex<u64>,
    /// Jeton actuellement valable
    valid_token: Mutex<String>,
    create_delay_ms: AtomicUsize,
    users: Mutex<HashMap<String, FakeUser>>,
    /// Jeton Matrix actuel du robot (une régénération invalide le précédent)
    bot_token: Mutex<Option<String>>,
    /// Sessions personnelles : id -> (utilisateur MAS, révoquée ?)
    sessions: Mutex<HashMap<String, (String, bool)>>,
    list_calls: AtomicUsize,
    /// Les désactivations échouent (500) tant que c'est vrai
    fail_deactivate: AtomicBool,
    session_calls: AtomicUsize,
    regenerate_calls: AtomicUsize,
    /// Dernières portées et durée demandées
    last_scope: Mutex<String>,
    last_expires_in: Mutex<u64>,
}

impl FakeMas {
    fn authorized(&self, headers: &HeaderMap) -> bool {
        let expected = format!("Bearer {}", self.valid_token.lock().unwrap());
        headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            == Some(expected.as_str())
    }

    fn user(&self, name: &str) -> Option<FakeUser> {
        self.users.lock().unwrap().get(name).cloned()
    }
}

fn user_json(name: &str, u: &FakeUser) -> serde_json::Value {
    serde_json::json!({ "data": { "type": "user", "id": u.id,
        "attributes": { "username": name, "admin": u.admin } } })
}

fn session_json(id: &str, token: Option<&str>) -> serde_json::Value {
    serde_json::json!({ "data": { "type": "personal-session", "id": id,
        "attributes": { "access_token": token } } })
}

async fn spawn_fake_mas() -> (String, Arc<FakeMas>) {
    let mas = Arc::new(FakeMas::default());
    *mas.expires_in.lock().unwrap() = 300;
    {
        let mut users = mas.users.lock().unwrap();
        for (name, admin) in [("admin1", true), ("member1", false), ("taken", false)] {
            users.insert(
                name.into(),
                FakeUser {
                    id: format!("01USER{name}"),
                    admin,
                    password: Some("x".into()),
                    active: true,
                    locked: false,
                },
            );
        }
    }

    async fn token(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        axum::Form(form): axum::Form<HashMap<String, String>>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        // client_secret_basic : base64("<id>:<secret>")
        use base64::{Engine, engine::general_purpose::STANDARD};
        let expected = format!(
            "Basic {}",
            STANDARD.encode(format!("{CLIENT_ID}:{CLIENT_SECRET}"))
        );
        let ok_auth = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            == Some(expected.as_str());
        let ok_form = form.get("grant_type").map(String::as_str) == Some("client_credentials")
            && form.get("scope").map(String::as_str) == Some("urn:mas:admin");
        if !ok_auth || !ok_form {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let n = mas.token_calls.fetch_add(1, Ordering::SeqCst) + 1;
        let tok = format!("mas-admin-{n}");
        *mas.valid_token.lock().unwrap() = tok.clone();
        Ok(Json(serde_json::json!({
            "access_token": tok, "token_type": "Bearer",
            "expires_in": *mas.expires_in.lock().unwrap()
        })))
    }

    async fn by_username(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        Path(name): Path<String>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        if !mas.authorized(&headers) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let u = mas.user(&name).ok_or(StatusCode::NOT_FOUND)?;
        Ok(Json(user_json(&name, &u)))
    }

    async fn create_user(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Result<(StatusCode, Json<serde_json::Value>), StatusCode> {
        if !mas.authorized(&headers) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        mas.create_calls.fetch_add(1, Ordering::SeqCst);
        let delay = mas.create_delay_ms.load(Ordering::SeqCst) as u64;
        if delay > 0 {
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
        let name = body["username"].as_str().unwrap().to_owned();
        if name == "badname" {
            return Err(StatusCode::BAD_REQUEST);
        }
        let mut users = mas.users.lock().unwrap();
        if users.contains_key(&name) {
            return Err(StatusCode::CONFLICT);
        }
        let u = FakeUser {
            id: format!("01USER{name}"),
            admin: false,
            password: None,
            active: true,
            locked: false,
        };
        let json = user_json(&name, &u);
        users.insert(name, u);
        Ok((StatusCode::CREATED, Json(json)))
    }

    fn find_by_id(mas: &FakeMas, id: &str) -> Option<String> {
        mas.users
            .lock()
            .unwrap()
            .iter()
            .find(|(_, u)| u.id == id)
            .map(|(n, _)| n.clone())
    }

    async fn set_password(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        Path(id): Path<String>,
        Json(body): Json<serde_json::Value>,
    ) -> Result<StatusCode, StatusCode> {
        if !mas.authorized(&headers) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let name = find_by_id(&mas, &id).ok_or(StatusCode::NOT_FOUND)?;
        let pw = body["password"].as_str().unwrap();
        if pw == "weak" {
            return Err(StatusCode::BAD_REQUEST);
        }
        mas.users.lock().unwrap().get_mut(&name).unwrap().password = Some(pw.to_owned());
        Ok(StatusCode::OK)
    }

    async fn deactivate(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        Path(id): Path<String>,
    ) -> Result<StatusCode, StatusCode> {
        if !mas.authorized(&headers) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        if mas.fail_deactivate.load(Ordering::SeqCst) {
            return Err(StatusCode::INTERNAL_SERVER_ERROR);
        }
        let name = find_by_id(&mas, &id).ok_or(StatusCode::NOT_FOUND)?;
        mas.users.lock().unwrap().get_mut(&name).unwrap().active = false;
        Ok(StatusCode::OK)
    }

    async fn list_users(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<serde_json::Value>, StatusCode> {
        if !mas.authorized(&headers) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        mas.list_calls.fetch_add(1, Ordering::SeqCst);
        let active_only = q.get("filter[status]").map(String::as_str) == Some("active");
        let first: usize = q.get("page[first]").map_or(10, |v| v.parse().unwrap());
        let after = q.get("page[after]");
        let mut all: Vec<(String, FakeUser)> = mas
            .users
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, u)| !active_only || (u.active && !u.locked))
            .map(|(n, u)| (n.clone(), u.clone()))
            .collect();
        all.sort_by(|a, b| a.1.id.cmp(&b.1.id));
        let data: Vec<_> = all
            .into_iter()
            .filter(|(_, u)| after.is_none_or(|a| u.id.as_str() > a.as_str()))
            .take(first)
            .map(|(n, u)| {
                serde_json::json!({ "type": "user", "id": u.id,
                    "attributes": { "username": n, "admin": u.admin,
                        "locked_at": u.locked.then_some("2026-01-01T00:00:00Z"),
                        "deactivated_at": (!u.active).then_some("2026-01-01T00:00:00Z") },
                    "meta": { "page": { "cursor": u.id } } })
            })
            .collect();
        Ok(Json(serde_json::json!({ "data": data })))
    }

    async fn create_session(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Result<(StatusCode, Json<serde_json::Value>), StatusCode> {
        if !mas.authorized(&headers) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let n = mas.session_calls.fetch_add(1, Ordering::SeqCst) + 1;
        let id = format!("01SESSION{n}");
        mas.sessions.lock().unwrap().insert(
            id.clone(),
            (body["actor_user_id"].as_str().unwrap().into(), false),
        );
        *mas.last_scope.lock().unwrap() = body["scope"].as_str().unwrap().into();
        *mas.last_expires_in.lock().unwrap() = body["expires_in"].as_u64().unwrap();
        let token = format!("bot-s{n}-0");
        *mas.bot_token.lock().unwrap() = Some(token.clone());
        Ok((StatusCode::CREATED, Json(session_json(&id, Some(&token)))))
    }

    async fn regenerate(
        State(mas): State<Arc<FakeMas>>,
        headers: HeaderMap,
        Path(id): Path<String>,
    ) -> Result<(StatusCode, Json<serde_json::Value>), StatusCode> {
        if !mas.authorized(&headers) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let revoked = mas
            .sessions
            .lock()
            .unwrap()
            .get(&id)
            .ok_or(StatusCode::NOT_FOUND)?
            .1;
        if revoked {
            return Err(StatusCode::UNPROCESSABLE_ENTITY);
        }
        let n = mas.regenerate_calls.fetch_add(1, Ordering::SeqCst) + 1;
        let token = format!("bot-{id}-{n}");
        *mas.bot_token.lock().unwrap() = Some(token.clone());
        Ok((StatusCode::CREATED, Json(session_json(&id, Some(&token)))))
    }

    let app = Router::new()
        .route("/oauth2/token", post(token))
        .route("/api/admin/v1/personal-sessions", post(create_session))
        .route(
            "/api/admin/v1/personal-sessions/{id}/regenerate",
            post(regenerate),
        )
        .route("/api/admin/v1/users/by-username/{name}", get(by_username))
        .route("/api/admin/v1/users", post(create_user).get(list_users))
        .route("/api/admin/v1/users/{id}/set-password", post(set_password))
        .route("/api/admin/v1/users/{id}/deactivate", post(deactivate))
        .with_state(mas.clone());
    (serve(app).await, mas)
}

const ESCROW_SECRET: &str = "secret-sequestre-de-test";

/// Faux séquestre : route admin d'effacement, avec le secret partagé.
#[derive(Default)]
struct FakeEscrow {
    deleted: Mutex<Vec<String>>,
    /// Répond 500 tant que c'est vrai
    fail: AtomicBool,
}

async fn spawn_fake_escrow() -> (String, Arc<FakeEscrow>) {
    async fn delete_key(
        State(e): State<Arc<FakeEscrow>>,
        headers: HeaderMap,
        Path(user_id): Path<String>,
    ) -> StatusCode {
        let ok = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            == Some(format!("Bearer {ESCROW_SECRET}").as_str());
        if !ok {
            return StatusCode::UNAUTHORIZED;
        }
        if e.fail.load(Ordering::SeqCst) {
            return StatusCode::INTERNAL_SERVER_ERROR;
        }
        e.deleted.lock().unwrap().push(user_id);
        StatusCode::NO_CONTENT
    }
    let e = Arc::new(FakeEscrow::default());
    let app = Router::new()
        .route(
            "/v1/admin/recovery-key/{user_id}",
            axum::routing::delete(delete_key),
        )
        .with_state(e.clone());
    (serve(app).await, e)
}

struct TestApp {
    router: Router,
    escrow: Arc<FakeEscrow>,
    state: Arc<AppState<MemoryInvitationStore>>,
    mas: Arc<FakeMas>,
    hs: Arc<FakeHs>,
}

fn test_bot() -> Bot {
    Bot::new(BotConfig {
        username: "causette".into(),
        display_name: "Causette".into(),
        group_name: "Toute l'association".into(),
    })
}

async fn app_with_ttl(ttl: i64) -> TestApp {
    build_app(ttl, None).await
}

/// Application avec le robot et le groupe commun (pas encore mis en place : `bot.setup`).
async fn app_with_bot() -> TestApp {
    build_app(INVITE_TTL_SECS, Some(test_bot())).await
}

async fn build_app(ttl: i64, bot: Option<Bot>) -> TestApp {
    let (mas_url, mas) = spawn_fake_mas().await;
    let (homeserver, hs) = spawn_fake_homeserver(mas.clone()).await;
    let (escrow_url, escrow) = spawn_fake_escrow().await;
    let http = reqwest::Client::new();
    let state = Arc::new(AppState {
        store: MemoryInvitationStore::default(),
        mas: MasClient::new(http.clone(), &mas_url, CLIENT_ID, CLIENT_SECRET),
        escrow: Some(EscrowClient::new(http.clone(), &escrow_url, ESCROW_SECRET)),
        http,
        homeserver,
        invite_ttl_secs: ttl,
        bot,
    });
    TestApp {
        router: router(state.clone(), vec![]),
        escrow,
        state,
        mas,
        hs,
    }
}

async fn app() -> TestApp {
    app_with_ttl(INVITE_TTL_SECS).await
}

impl TestApp {
    async fn call(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<serde_json::Value>,
    ) -> (StatusCode, serde_json::Value) {
        let mut req = Request::builder().method(method).uri(uri);
        if let Some(t) = token {
            req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        let req = match body {
            Some(b) => req
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let res = self.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let json = if bytes.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (status, json)
    }

    /// Crée une invitation en tant qu'admin et renvoie (id, jeton).
    async fn invite(&self) -> (i64, String) {
        let (s, b) = self
            .call(Method::POST, "/v1/invitations", Some("token-admin1"), None)
            .await;
        assert_eq!(s, StatusCode::CREATED, "{b}");
        (
            b["id"].as_i64().unwrap(),
            b["token"].as_str().unwrap().into(),
        )
    }

    async fn redeem(&self, token: &str, username: &str, password: &str) -> (StatusCode, String) {
        let (s, b) = self
            .call(
                Method::POST,
                "/v1/invitations/redeem",
                None,
                Some(serde_json::json!({ "token": token, "username": username, "password": password })),
            )
            .await;
        let code = b["error"]
            .as_str()
            .or(b["username"].as_str())
            .unwrap_or_default()
            .to_owned();
        (s, code)
    }

    async fn verify(&self, token: &str) -> (StatusCode, serde_json::Value) {
        self.call(
            Method::POST,
            "/v1/invitations/verify",
            None,
            Some(serde_json::json!({ "token": token })),
        )
        .await
    }
}

// --- authentification et rôle admin ---------------------------------------------------------

#[tokio::test]
async fn admin_routes_require_a_valid_matrix_token() {
    let app = app().await;
    for token in [None, Some("token-revoked"), Some("nimporte-quoi")] {
        let (s, b) = app.call(Method::GET, "/v1/invitations", token, None).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{token:?}");
        assert_eq!(b["error"], "unauthorized");
    }
    // homeserver en panne : erreur serveur, pas un faux 401/403
    let (s, b) = app
        .call(Method::GET, "/v1/invitations", Some("token-down"), None)
        .await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(b["error"], "internal_error");
}

#[tokio::test]
async fn non_admins_get_403_on_every_admin_route() {
    let app = app().await;
    let (id, _) = app.invite().await;
    // member1 : compte MAS non admin ; ghost : inconnu de MAS
    for who in ["token-member1", "token-ghost"] {
        let (s, b) = app
            .call(Method::POST, "/v1/invitations", Some(who), None)
            .await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{who}");
        assert_eq!(b["error"], "forbidden");
        let (s, _) = app
            .call(Method::GET, "/v1/invitations", Some(who), None)
            .await;
        assert_eq!(s, StatusCode::FORBIDDEN);
        let (s, _) = app
            .call(
                Method::DELETE,
                &format!("/v1/invitations/{id}"),
                Some(who),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::FORBIDDEN);
    }
    // l'invitation n'a pas été touchée
    assert_eq!(app.state.store.list_pending(0).await.unwrap().len(), 1);
}

// --- invitations : création, liste, annulation -----------------------------------------------

#[tokio::test]
async fn admin_creates_lists_and_cancels() {
    let app = app().await;
    let (id1, tok1) = app.invite().await;
    let (id2, _) = app.invite().await;
    assert_ne!(id1, id2);

    let (s, b) = app
        .call(Method::GET, "/v1/invitations", Some("token-admin1"), None)
        .await;
    assert_eq!(s, StatusCode::OK);
    let list = b["invitations"].as_array().unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0]["created_by"], "@admin1:localhost");
    // le jeton n'est jamais relisible
    assert!(!b.to_string().contains(&tok1));
    assert!(list[0].get("token").is_none() && list[0].get("token_hash").is_none());
    let (created, expires) = (
        list[0]["created_at"].as_i64().unwrap(),
        list[0]["expires_at"].as_i64().unwrap(),
    );
    assert_eq!(expires - created, INVITE_TTL_SECS, "7 jours");

    let uri = format!("/v1/invitations/{id1}");
    let (s, _) = app
        .call(Method::DELETE, &uri, Some("token-admin1"), None)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    // idempotent
    let (s, _) = app
        .call(Method::DELETE, &uri, Some("token-admin1"), None)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);

    let (_, b) = app
        .call(Method::GET, "/v1/invitations", Some("token-admin1"), None)
        .await;
    assert_eq!(b["invitations"].as_array().unwrap().len(), 1);

    let (s, b) = app.verify(&tok1).await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::GONE, Some("invitation_cancelled"))
    );

    let (s, b) = app
        .call(
            Method::DELETE,
            "/v1/invitations/9999",
            Some("token-admin1"),
            None,
        )
        .await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::NOT_FOUND, Some("invitation_not_found"))
    );
}

#[tokio::test]
async fn token_is_stored_hashed_only() {
    let app = app().await;
    let (_, token) = app.invite().await;
    assert!(token.len() >= 43);
    let all = app.state.store.invitations.lock().unwrap().clone();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].token_hash, accueil::hash_token(&token));
    assert_ne!(all[0].token_hash, token.as_bytes());
}

// --- vérification et utilisation -------------------------------------------------------------

#[tokio::test]
async fn valid_invitation_creates_an_account_with_a_password() {
    let app = app().await;
    let (_, token) = app.invite().await;

    let (s, b) = app.verify(&token).await;
    assert_eq!((s, &b["valid"]), (StatusCode::OK, &serde_json::json!(true)));

    let (s, name) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!((s, name.as_str()), (StatusCode::CREATED, "marie"));
    let u = app.mas.user("marie").unwrap();
    assert_eq!(u.password.as_deref(), Some("un-bon-mot-de-passe"));
    assert!(!u.admin && u.active);

    // usage unique
    let (s, code) = app.redeem(&token, "autre", "un-bon-mot-de-passe").await;
    assert_eq!((s, code.as_str()), (StatusCode::GONE, "invitation_used"));
    assert!(app.mas.user("autre").is_none());
    let (s, b) = app.verify(&token).await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::GONE, Some("invitation_used"))
    );
    // plus listée
    assert!(app.state.store.list_pending(0).await.unwrap().is_empty());
}

#[tokio::test]
async fn unknown_expired_and_cancelled_invitations_are_refused() {
    let app = app().await;
    let (s, code) = app.redeem("inconnu", "marie", "un-bon-mot-de-passe").await;
    assert_eq!(
        (s, code.as_str()),
        (StatusCode::NOT_FOUND, "invitation_not_found")
    );
    let (s, _) = app.verify("inconnu").await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // expirée (durée 0 : expire à l'instant de sa création)
    let expired = app_with_ttl(0).await;
    let (_, token) = expired.invite().await;
    let (s, b) = expired.verify(&token).await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::GONE, Some("invitation_expired"))
    );
    let (s, code) = expired.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!((s, code.as_str()), (StatusCode::GONE, "invitation_expired"));
    assert!(expired.mas.user("marie").is_none());

    // annulée
    let (id, token) = app.invite().await;
    app.call(
        Method::DELETE,
        &format!("/v1/invitations/{id}"),
        Some("token-admin1"),
        None,
    )
    .await;
    let (s, code) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!(
        (s, code.as_str()),
        (StatusCode::GONE, "invitation_cancelled")
    );
    assert!(app.mas.user("marie").is_none());
}

#[tokio::test]
async fn cancelling_a_used_invitation_is_refused() {
    let app = app().await;
    let (id, token) = app.invite().await;
    app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    let (s, b) = app
        .call(
            Method::DELETE,
            &format!("/v1/invitations/{id}"),
            Some("token-admin1"),
            None,
        )
        .await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::CONFLICT, Some("invitation_used"))
    );
}

#[tokio::test]
async fn two_simultaneous_uses_create_a_single_account() {
    let app = app().await;
    app.mas.create_delay_ms.store(300, Ordering::SeqCst);
    let (_, token) = app.invite().await;

    let (a, b) = tokio::join!(
        app.redeem(&token, "premier", "un-bon-mot-de-passe"),
        app.redeem(&token, "second", "un-bon-mot-de-passe"),
    );
    let mut statuses = [a.0, b.0];
    statuses.sort();
    assert_eq!(
        statuses,
        [StatusCode::CREATED, StatusCode::GONE],
        "{a:?} {b:?}"
    );
    assert_eq!(app.mas.create_calls.load(Ordering::SeqCst), 1);
    let created = ["premier", "second"]
        .iter()
        .filter(|n| app.mas.user(n).is_some())
        .count();
    assert_eq!(created, 1);
}

// --- erreurs exploitables par la page « Rejoindre » ------------------------------------------

#[tokio::test]
async fn username_errors_leave_the_invitation_usable() {
    let app = app().await;
    let (_, token) = app.invite().await;

    // refusé avant d'appeler MAS
    for bad in ["", "Marie", "ma rie", "a/b", "-x"] {
        let (s, code) = app.redeem(&token, bad, "un-bon-mot-de-passe").await;
        assert_eq!(
            (s, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_username"),
            "{bad}"
        );
    }
    assert_eq!(app.mas.create_calls.load(Ordering::SeqCst), 0);
    // refusé par MAS
    let (s, code) = app.redeem(&token, "badname", "un-bon-mot-de-passe").await;
    assert_eq!(
        (s, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_username")
    );
    // déjà pris
    let (s, code) = app.redeem(&token, "taken", "un-bon-mot-de-passe").await;
    assert_eq!((s, code.as_str()), (StatusCode::CONFLICT, "username_taken"));

    // l'invitation est intacte : un identifiant libre fonctionne ensuite
    let (s, code) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!((s, code.as_str()), (StatusCode::CREATED, "marie"));
}

#[tokio::test]
async fn weak_password_keeps_the_username_and_the_invitation() {
    let app = app().await;
    let (_, token) = app.invite().await;

    let (s, code) = app.redeem(&token, "marie", "weak").await;
    assert_eq!(
        (s, code.as_str()),
        (StatusCode::BAD_REQUEST, "weak_password")
    );
    // le compte existe sans mot de passe : il ne peut pas se connecter
    assert_eq!(app.mas.user("marie").unwrap().password, None);
    // l'invitation reste valable
    assert_eq!(app.verify(&token).await.0, StatusCode::OK);
    for pw in ["", &"x".repeat(1000)] {
        let (s, code) = app.redeem(&token, "marie", pw).await;
        assert_eq!(
            (s, code.as_str()),
            (StatusCode::BAD_REQUEST, "weak_password")
        );
    }

    // un autre identifiant refusé ne fait pas perdre le compte en attente
    let (s, code) = app.redeem(&token, "taken", "un-bon-mot-de-passe").await;
    assert_eq!((s, code.as_str()), (StatusCode::CONFLICT, "username_taken"));
    assert!(app.mas.user("marie").unwrap().active);

    // même identifiant, bon mot de passe : pas « identifiant pris », le compte est repris
    let creates = app.mas.create_calls.load(Ordering::SeqCst);
    let (s, code) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!((s, code.as_str()), (StatusCode::CREATED, "marie"));
    assert_eq!(app.mas.create_calls.load(Ordering::SeqCst), creates);
    assert_eq!(
        app.mas.user("marie").unwrap().password.as_deref(),
        Some("un-bon-mot-de-passe")
    );
}

#[tokio::test]
async fn weak_password_then_other_username_deactivates_the_abandoned_account() {
    let app = app().await;
    let (_, token) = app.invite().await;
    app.redeem(&token, "marie", "weak").await;

    let (s, code) = app.redeem(&token, "marie2", "un-bon-mot-de-passe").await;
    assert_eq!((s, code.as_str()), (StatusCode::CREATED, "marie2"));
    assert!(
        !app.mas.user("marie").unwrap().active,
        "compte abandonné désactivé"
    );
    assert!(app.mas.user("marie2").unwrap().active);
}

#[tokio::test]
async fn cancelling_deactivates_a_pending_passwordless_account() {
    let app = app().await;
    let (id, token) = app.invite().await;
    app.redeem(&token, "marie", "weak").await;
    let (s, _) = app
        .call(
            Method::DELETE,
            &format!("/v1/invitations/{id}"),
            Some("token-admin1"),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert!(!app.mas.user("marie").unwrap().active);
}

// --- jeton admin MAS --------------------------------------------------------------------------

#[tokio::test]
async fn mas_admin_token_is_cached_until_expiry() {
    let app = app().await;
    for _ in 0..3 {
        app.call(Method::GET, "/v1/invitations", Some("token-admin1"), None)
            .await;
    }
    assert_eq!(app.mas.token_calls.load(Ordering::SeqCst), 1);

    // durée de vie plus courte que la marge de renouvellement : jamais réutilisé
    let short = self::app().await;
    *short.mas.expires_in.lock().unwrap() = 10;
    for _ in 0..2 {
        let (s, _) = short
            .call(Method::GET, "/v1/invitations", Some("token-admin1"), None)
            .await;
        assert_eq!(s, StatusCode::OK);
    }
    assert_eq!(short.mas.token_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn mas_token_revoked_early_is_renewed_once() {
    let app = app().await;
    app.call(Method::GET, "/v1/invitations", Some("token-admin1"), None)
        .await;
    // MAS ne reconnaît plus le jeton en cache
    *app.mas.valid_token.lock().unwrap() = "autre".into();
    let (s, _) = app
        .call(Method::GET, "/v1/invitations", Some("token-admin1"), None)
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(app.mas.token_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn wrong_mas_client_secret_is_an_internal_error() {
    let (mas_url, mas) = spawn_fake_mas().await;
    let (homeserver, hs) = spawn_fake_homeserver(mas.clone()).await;
    let http = reqwest::Client::new();
    let state = Arc::new(AppState {
        store: MemoryInvitationStore::default(),
        mas: MasClient::new(http.clone(), &mas_url, CLIENT_ID, "mauvais"),
        http,
        homeserver,
        invite_ttl_secs: INVITE_TTL_SECS,
        bot: None,
        escrow: None,
    });
    let app = TestApp {
        router: router(state.clone(), vec![]),
        escrow: Arc::new(FakeEscrow::default()),
        state,
        mas,
        hs,
    };
    let (s, b) = app
        .call(Method::GET, "/v1/invitations", Some("token-admin1"), None)
        .await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::INTERNAL_SERVER_ERROR, Some("internal_error"))
    );
}

#[tokio::test]
async fn cors_allows_the_configured_origin_only() {
    let app = app().await;
    let state = app.state.clone();
    let router = router(state, vec!["http://localhost:5173".parse().unwrap()]);
    for (origin, expected) in [
        ("http://localhost:5173", Some("http://localhost:5173")),
        ("http://evil.example", None),
    ] {
        let req = Request::builder()
            .method(Method::OPTIONS)
            .uri("/v1/invitations/redeem")
            .header(header::ORIGIN, origin)
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "content-type")
            .body(Body::empty())
            .unwrap();
        let res = router.clone().oneshot(req).await.unwrap();
        let got = res
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok());
        assert_eq!(got, expected, "{origin}");
    }
}

// --- robot et groupe commun -------------------------------------------------------------------

impl TestApp {
    fn bot(&self) -> &Bot {
        self.state.bot.as_ref().unwrap()
    }

    fn rooms(&self) -> Vec<FakeRoom> {
        self.hs.rooms.lock().unwrap().clone()
    }

    fn invites(&self) -> Vec<(String, String)> {
        self.hs.invites.lock().unwrap().clone()
    }
}

#[tokio::test]
async fn setup_creates_the_robot_and_an_encrypted_group_once() {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();

    // compte robot sans mot de passe, session avec la portée Matrix et un appareil dédié, courte durée
    let robot = app.mas.user("causette").unwrap();
    assert!(robot.password.is_none() && !robot.admin);
    let scope = app.mas.last_scope.lock().unwrap().clone();
    assert!(scope.contains("urn:matrix:client:api:*"));
    assert!(scope.contains("urn:matrix:client:device:"));
    assert_eq!(*app.mas.last_expires_in.lock().unwrap(), 3600);
    assert_eq!(
        app.hs.displayname.lock().unwrap().as_deref(),
        Some("Causette")
    );
    assert_eq!(app.bot().user_id().as_deref(), Some("@causette:localhost"));

    // groupe : chiffré, historique partagé, privé
    let rooms = app.rooms();
    assert_eq!(rooms.len(), 1);
    assert_eq!(rooms[0].name, "Toute l'association");
    assert!(rooms[0].encrypted);
    assert_eq!(rooms[0].history, "shared");
    assert_eq!(rooms[0].preset, "private_chat");
    let stored = app.state.store.group().await.unwrap().unwrap();
    assert_eq!(stored.room_id, rooms[0].id);

    // idempotent : pas de doublon, pas de nouvelle session
    app.bot().setup(&app.state).await.unwrap();
    assert_eq!(app.rooms().len(), 1);
    assert_eq!(app.mas.session_calls.load(Ordering::SeqCst), 1);

    // « redémarrage » : même base, nouveau processus -> `regenerate`, ni nouvelle session ni doublon
    test_bot().setup(&app.state).await.unwrap();
    assert_eq!(app.rooms().len(), 1);
    assert_eq!(app.mas.session_calls.load(Ordering::SeqCst), 1);
    assert_eq!(app.mas.regenerate_calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        app.mas.create_calls.load(Ordering::SeqCst),
        1,
        "robot créé une fois"
    );
}

#[tokio::test]
async fn changed_group_name_renames_without_duplicate() {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();
    let renamed = Bot::new(BotConfig {
        group_name: "Tout le syndicat".into(),
        ..BotConfig::default()
    });
    renamed.setup(&app.state).await.unwrap();
    let rooms = app.rooms();
    assert_eq!(rooms.len(), 1);
    assert_eq!(rooms[0].name, "Tout le syndicat");
    assert_eq!(
        app.state.store.group().await.unwrap().unwrap().name,
        "Tout le syndicat"
    );
}

#[tokio::test]
async fn redeem_invites_the_new_member_into_the_group() {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();
    let (_, token) = app.invite().await;
    let (s, _) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(
        app.invites(),
        vec![(app.rooms()[0].id.clone(), "@marie:localhost".to_owned())]
    );
    assert!(app.state.store.group_invites().await.unwrap().is_empty());
}

#[tokio::test]
async fn redeem_sets_the_bot_up_lazily_if_startup_did_not() {
    let app = app_with_bot().await;
    let (_, token) = app.invite().await;
    let (s, _) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(app.rooms().len(), 1);
    assert_eq!(app.invites().len(), 1);
}

#[tokio::test]
async fn failed_group_invite_does_not_fail_signup_and_is_retried() {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();
    app.hs.fail_invites.store(true, Ordering::SeqCst);

    let (_, token) = app.invite().await;
    let (s, name) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!((s, name.as_str()), (StatusCode::CREATED, "marie"));
    assert!(app.invites().is_empty());
    assert_eq!(app.state.store.group_invites().await.unwrap(), ["marie"]);

    // reprise périodique une fois le homeserver rétabli
    app.hs.fail_invites.store(false, Ordering::SeqCst);
    app.bot().maintain(&app.state).await;
    assert_eq!(app.invites().len(), 1);
    assert_eq!(app.invites()[0].1, "@marie:localhost");
    assert!(app.state.store.group_invites().await.unwrap().is_empty());

    // plus rien à reprendre
    app.bot().maintain(&app.state).await;
    assert_eq!(app.invites().len(), 1);
}

#[tokio::test]
async fn already_a_member_counts_as_invited() {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();
    app.hs
        .members
        .lock()
        .unwrap()
        .push("@marie:localhost".into());
    let (_, token) = app.invite().await;
    let (s, _) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!(s, StatusCode::CREATED);
    assert!(app.state.store.group_invites().await.unwrap().is_empty());
}

#[tokio::test]
async fn expired_robot_token_is_regenerated() {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();
    // le jeton expire côté homeserver
    *app.mas.bot_token.lock().unwrap() = Some("expire-ailleurs".into());
    let (_, token) = app.invite().await;
    let (s, _) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(app.invites().len(), 1);
    assert_eq!(app.mas.regenerate_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn revoked_robot_session_is_replaced() {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();
    for (_, revoked) in app.mas.sessions.lock().unwrap().values_mut() {
        *revoked = true;
    }
    *app.mas.bot_token.lock().unwrap() = Some("revoque".into());
    let (_, token) = app.invite().await;
    let (s, _) = app.redeem(&token, "marie", "un-bon-mot-de-passe").await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(app.invites().len(), 1);
    assert_eq!(app.mas.session_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn bot_route_exposes_the_robot_id_once_ready() {
    let app = app_with_bot().await;
    let (s, b) = app.call(Method::GET, "/v1/bot", None, None).await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::SERVICE_UNAVAILABLE, Some("bot_unavailable"))
    );
    app.bot().setup(&app.state).await.unwrap();
    let (s, b) = app.call(Method::GET, "/v1/bot", None, None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["user_id"], "@causette:localhost");
    // sans robot configuré : indisponible
    let plain = app_with_ttl(INVITE_TTL_SECS).await;
    let (s, _) = plain.call(Method::GET, "/v1/bot", None, None).await;
    assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
}

// --- membres : liste et départ (#14) ------------------------------------------------------------

impl TestApp {
    async fn members(&self, token: &str) -> (StatusCode, serde_json::Value) {
        self.call(Method::GET, "/v1/members", Some(token), None)
            .await
    }

    async fn remove(&self, token: &str, username: &str) -> (StatusCode, serde_json::Value) {
        self.call(
            Method::DELETE,
            &format!("/v1/members/{username}"),
            Some(token),
            None,
        )
        .await
    }
}

fn usernames(body: &serde_json::Value) -> Vec<String> {
    body["members"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["username"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn member_routes_require_an_admin() {
    let app = app().await;
    for token in [None, Some("token-revoked")] {
        let (s, _) = app.call(Method::GET, "/v1/members", token, None).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
        let (s, _) = app
            .call(Method::DELETE, "/v1/members/member1", token, None)
            .await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }
    for who in ["token-member1", "token-ghost"] {
        assert_eq!(app.members(who).await.0, StatusCode::FORBIDDEN, "{who}");
        let (s, b) = app.remove(who, "taken").await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{who}");
        assert_eq!(b["error"], "forbidden");
    }
    // rien n'a été touché
    assert!(app.mas.user("taken").unwrap().active);
    assert!(app.escrow.deleted.lock().unwrap().is_empty());
    assert!(app.state.store.escrow_erasures().await.unwrap().is_empty());
}

#[tokio::test]
async fn list_has_active_members_without_the_bot_nor_inactive_accounts() {
    let app = app_with_bot().await;
    app.state
        .bot
        .as_ref()
        .unwrap()
        .setup(&app.state)
        .await
        .unwrap();
    {
        let mut users = app.mas.users.lock().unwrap();
        for (name, active, locked) in [("gone", false, false), ("locked", true, true)] {
            users.insert(
                name.into(),
                FakeUser {
                    id: format!("01USER{name}"),
                    admin: false,
                    password: None,
                    active,
                    locked,
                },
            );
        }
    }
    app.hs
        .names
        .lock()
        .unwrap()
        .insert("@member1:localhost".into(), "Marie Dupont".into());
    let (s, b) = app.members("token-admin1").await;
    assert_eq!(s, StatusCode::OK, "{b}");
    // robot, désactivé et verrouillé exclus ; tri par nom affiché (sinon identifiant)
    assert_eq!(usernames(&b), ["admin1", "member1", "taken"]);
    let admin = &b["members"][0];
    assert_eq!(admin["user_id"], "@admin1:localhost");
    assert_eq!(admin["display_name"], "admin1");
    assert_eq!(admin["admin"], true);
    let marie = &b["members"][1];
    assert_eq!(marie["display_name"], "Marie Dupont");
    assert_eq!(marie["admin"], false);
}

/// Application avec robot en place et trois comptes actifs de plus (`m1`, `m2`, `m3`).
async fn app_for_names() -> TestApp {
    let app = app_with_bot().await;
    app.bot().setup(&app.state).await.unwrap();
    let mut users = app.mas.users.lock().unwrap();
    for name in ["m1", "m2", "m3"] {
        users.insert(
            name.into(),
            FakeUser {
                id: format!("01USER{name}"),
                admin: false,
                password: None,
                active: true,
                locked: false,
            },
        );
    }
    drop(users);
    app
}

fn display_names(body: &serde_json::Value) -> Vec<(String, String)> {
    body["members"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            (
                m["username"].as_str().unwrap().to_owned(),
                m["display_name"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

#[tokio::test]
async fn list_takes_names_from_the_common_group_without_any_profile_call() {
    let app = app_for_names().await;
    {
        let mut joined = app.hs.joined.lock().unwrap();
        for (u, n) in [
            ("admin1", "  Alice  "),
            ("member1", "Bob"),
            ("taken", "Carole"),
            ("m1", "Denis"),
            ("m2", "Eve"),
            ("m3", "Fred"),
            ("causette", "Causette"),
        ] {
            joined.insert(format!("@{u}:localhost"), n.into());
        }
    }
    let (s, b) = app.members("token-admin1").await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(app.hs.joined_calls.load(Ordering::SeqCst), 1);
    assert_eq!(app.hs.profile_calls.load(Ordering::SeqCst), 0);
    let names: Vec<_> = display_names(&b).into_iter().map(|(_, n)| n).collect();
    assert_eq!(names, ["Alice", "Bob", "Carole", "Denis", "Eve", "Fred"]);
}

#[tokio::test]
async fn list_asks_the_profile_only_of_members_absent_from_the_group() {
    let app = app_for_names().await;
    {
        let mut joined = app.hs.joined.lock().unwrap();
        for (u, n) in [
            ("admin1", "Alice"),
            ("member1", "Bob"),
            ("taken", "Carole"),
            ("m1", "Denis"),
            ("m2", "Eve"),
            ("m3", "   "),
        ] {
            joined.insert(format!("@{u}:localhost"), n.into());
        }
    }
    app.hs
        .names
        .lock()
        .unwrap()
        .insert("@m3:localhost".into(), "Zoé".into());
    let (s, b) = app.members("token-admin1").await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(app.hs.joined_calls.load(Ordering::SeqCst), 1);
    // m3 : nom vide dans le groupe, donc un seul appel de profil
    assert_eq!(app.hs.profile_calls.load(Ordering::SeqCst), 1);
    assert!(display_names(&b).contains(&("m3".into(), "Zoé".into())));
}

#[tokio::test]
async fn list_falls_back_to_individual_profiles_when_the_group_call_fails() {
    let app = app_for_names().await;
    app.hs.fail_joined.store(true, Ordering::SeqCst);
    {
        let mut names = app.hs.names.lock().unwrap();
        names.insert("@member1:localhost".into(), "Marie Dupont".into());
        names.insert("@m2:localhost".into(), "Eve".into());
    }
    let (s, b) = app.members("token-admin1").await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(app.hs.joined_calls.load(Ordering::SeqCst), 1);
    // 6 comptes actifs hors robot : un appel de profil chacun
    assert_eq!(app.hs.profile_calls.load(Ordering::SeqCst), 6);
    let got = display_names(&b);
    assert!(got.contains(&("member1".into(), "Marie Dupont".into())));
    assert!(got.contains(&("m2".into(), "Eve".into())));
    assert!(got.contains(&("m1".into(), "m1".into())));
}

#[tokio::test]
async fn list_falls_back_to_the_username_when_profiles_are_rate_limited() {
    let app = app_for_names().await;
    app.hs.profile_429.store(true, Ordering::SeqCst);
    app.hs
        .joined
        .lock()
        .unwrap()
        .insert("@admin1:localhost".into(), "Alice".into());
    let (s, b) = app.members("token-admin1").await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(app.hs.profile_calls.load(Ordering::SeqCst), 5);
    let got = display_names(&b);
    assert!(got.contains(&("admin1".into(), "Alice".into())));
    for u in ["member1", "taken", "m1", "m2", "m3"] {
        assert!(got.contains(&(u.into(), u.into())), "{u}");
    }
}

#[tokio::test]
async fn list_follows_pagination() {
    let app = app().await;
    {
        let mut users = app.mas.users.lock().unwrap();
        for i in 0..230 {
            let name = format!("u{i:03}");
            users.insert(
                name.clone(),
                FakeUser {
                    id: format!("01USERU{i:03}"),
                    admin: false,
                    password: None,
                    active: true,
                    locked: false,
                },
            );
        }
    }
    let (s, b) = app.members("token-admin1").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(usernames(&b).len(), 233);
    assert!(app.mas.list_calls.load(Ordering::SeqCst) >= 3);
}

#[tokio::test]
async fn removing_a_member_deactivates_and_erases_the_escrow_entry() {
    let app = app().await;
    let (s, _) = app.remove("token-admin1", "member1").await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert!(!app.mas.user("member1").unwrap().active);
    assert_eq!(
        *app.escrow.deleted.lock().unwrap(),
        ["@member1:localhost".to_owned()]
    );
    assert!(app.state.store.escrow_erasures().await.unwrap().is_empty());
    // plus dans la liste
    let (_, b) = app.members("token-admin1").await;
    assert!(!usernames(&b).contains(&"member1".to_owned()));
}

#[tokio::test]
async fn removing_is_idempotent() {
    let app = app().await;
    assert_eq!(
        app.remove("token-admin1", "member1").await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.remove("token-admin1", "member1").await.0,
        StatusCode::NO_CONTENT
    );
    assert!(!app.mas.user("member1").unwrap().active);
}

#[tokio::test]
async fn cannot_remove_oneself_the_bot_or_unknown_members() {
    let app = app_with_bot().await;
    app.state
        .bot
        .as_ref()
        .unwrap()
        .setup(&app.state)
        .await
        .unwrap();
    let (s, b) = app.remove("token-admin1", "admin1").await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::CONFLICT, Some("cannot_remove_self"))
    );
    assert!(app.mas.user("admin1").unwrap().active);
    let (s, b) = app.remove("token-admin1", "causette").await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::CONFLICT, Some("cannot_remove_bot"))
    );
    assert!(app.mas.user("causette").unwrap().active);
    let (s, b) = app.remove("token-admin1", "personne").await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::NOT_FOUND, Some("member_not_found"))
    );
    let (s, b) = app.remove("token-admin1", "Pas.Valide").await;
    assert_eq!(
        (s, b["error"].as_str()),
        (StatusCode::BAD_REQUEST, Some("invalid_username"))
    );
    assert!(app.escrow.deleted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn failed_deactivation_erases_nothing() {
    let app = app().await;
    app.mas.fail_deactivate.store(true, Ordering::SeqCst);
    let (s, b) = app.remove("token-admin1", "member1").await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(b["error"], "internal_error");
    // le compte est resté actif : sa clé reste, rien n'est noté
    assert!(app.escrow.deleted.lock().unwrap().is_empty());
    assert!(app.state.store.escrow_erasures().await.unwrap().is_empty());
}

#[tokio::test]
async fn failed_escrow_erasure_is_noted_and_retried() {
    let app = app().await;
    app.escrow.fail.store(true, Ordering::SeqCst);
    // le retrait réussit (compte désactivé), l'effacement est noté
    let (s, _) = app.remove("token-admin1", "member1").await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert!(!app.mas.user("member1").unwrap().active);
    assert_eq!(
        app.state.store.escrow_erasures().await.unwrap(),
        ["@member1:localhost"]
    );
    // toujours en panne : reste noté
    accueil::members::flush_erasures(&app.state).await;
    assert_eq!(app.state.store.escrow_erasures().await.unwrap().len(), 1);
    // reprise une fois le séquestre revenu
    app.escrow.fail.store(false, Ordering::SeqCst);
    accueil::members::flush_erasures(&app.state).await;
    assert!(app.state.store.escrow_erasures().await.unwrap().is_empty());
    assert_eq!(
        *app.escrow.deleted.lock().unwrap(),
        ["@member1:localhost".to_owned()]
    );
}

#[tokio::test]
async fn removing_forgets_a_pending_common_group_invitation() {
    let app = app().await;
    app.state
        .store
        .add_group_invite("member1", 0)
        .await
        .unwrap();
    app.remove("token-admin1", "member1").await;
    assert!(app.state.store.group_invites().await.unwrap().is_empty());
}
