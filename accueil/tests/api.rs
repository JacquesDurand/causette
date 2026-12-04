//! Tests de l'API HTTP avec un stockage en mémoire, un faux homeserver (whoami) et un faux MAS
//! (point de jeton + API d'administration).

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use accueil::{
    AppState, INVITE_TTL_SECS,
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

/// Faux homeserver : `token-<nom>` → `@<nom>:localhost`, `token-down` → 500, le reste → 401.
async fn spawn_fake_homeserver() -> String {
    async fn whoami(headers: HeaderMap) -> Result<Json<serde_json::Value>, StatusCode> {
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
    let app = Router::new().route("/_matrix/client/v3/account/whoami", get(whoami));
    serve(app).await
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
        let name = find_by_id(&mas, &id).ok_or(StatusCode::NOT_FOUND)?;
        mas.users.lock().unwrap().get_mut(&name).unwrap().active = false;
        Ok(StatusCode::OK)
    }

    let app = Router::new()
        .route("/oauth2/token", post(token))
        .route("/api/admin/v1/users/by-username/{name}", get(by_username))
        .route("/api/admin/v1/users", post(create_user))
        .route("/api/admin/v1/users/{id}/set-password", post(set_password))
        .route("/api/admin/v1/users/{id}/deactivate", post(deactivate))
        .with_state(mas.clone());
    (serve(app).await, mas)
}

struct TestApp {
    router: Router,
    state: Arc<AppState<MemoryInvitationStore>>,
    mas: Arc<FakeMas>,
}

async fn app_with_ttl(ttl: i64) -> TestApp {
    let (mas_url, mas) = spawn_fake_mas().await;
    let http = reqwest::Client::new();
    let state = Arc::new(AppState {
        store: MemoryInvitationStore::default(),
        mas: MasClient::new(http.clone(), &mas_url, CLIENT_ID, CLIENT_SECRET),
        http,
        homeserver: spawn_fake_homeserver().await,
        invite_ttl_secs: ttl,
    });
    TestApp {
        router: router(state.clone(), vec![]),
        state,
        mas,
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
    let all = app.state.store.0.lock().unwrap().clone();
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
    let (mas_url, _mas) = spawn_fake_mas().await;
    let http = reqwest::Client::new();
    let state = Arc::new(AppState {
        store: MemoryInvitationStore::default(),
        mas: MasClient::new(http.clone(), &mas_url, CLIENT_ID, "mauvais"),
        http,
        homeserver: spawn_fake_homeserver().await,
        invite_ttl_secs: INVITE_TTL_SECS,
    });
    let app = TestApp {
        router: router(state.clone(), vec![]),
        state,
        mas: Arc::new(FakeMas::default()),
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
