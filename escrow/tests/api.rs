//! Tests de l'API HTTP avec un stockage en mémoire et un faux homeserver (whoami).

use std::sync::Arc;

use axum::{
    Json, Router,
    body::Body,
    http::{HeaderMap, Method, Request, StatusCode, header},
    routing::get,
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use escrow::{
    AppState, RecoveryKey, cipher::KeyCipher, router, store::KeyStore, store::MemoryKeyStore,
};
use http_body_util::BodyExt;
use tower::ServiceExt;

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
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

struct TestApp {
    router: Router,
    state: Arc<AppState<MemoryKeyStore>>,
}

async fn app() -> TestApp {
    let state = Arc::new(AppState {
        store: MemoryKeyStore::default(),
        cipher: KeyCipher::new(&[3u8; 32]).unwrap(),
        http: reqwest::Client::new(),
        homeserver: spawn_fake_homeserver().await,
    });
    TestApp {
        router: router(state.clone(), vec![]),
        state,
    }
}

impl TestApp {
    async fn call(
        &self,
        method: Method,
        token: Option<&str>,
        body: Option<serde_json::Value>,
    ) -> (StatusCode, serde_json::Value) {
        let mut req = Request::builder().method(method).uri("/v1/recovery-key");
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

    async fn put(&self, token: &str, key_id: &str, key: &[u8]) -> StatusCode {
        self.call(
            Method::PUT,
            Some(token),
            Some(serde_json::json!({ "key_id": key_id, "key": B64.encode(key) })),
        )
        .await
        .0
    }
}

#[tokio::test]
async fn health() {
    let app = app().await;
    let res = app
        .router
        .clone()
        .oneshot(Request::get("/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn rejects_missing_or_invalid_token() {
    let app = app().await;
    assert_eq!(
        app.call(Method::GET, None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.call(Method::GET, Some("token-revoked"), None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.call(Method::GET, Some("n'importe quoi"), None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn homeserver_failure_is_internal_error_not_unauthorized() {
    let app = app().await;
    let (status, body) = app.call(Method::GET, Some("token-down"), None).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body["error"], "internal_error");
}

#[tokio::test]
async fn get_without_key_is_not_found() {
    let app = app().await;
    assert_eq!(
        app.call(Method::GET, Some("token-alice"), None).await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn put_then_get_roundtrip() {
    let app = app().await;
    assert_eq!(
        app.put("token-alice", "kid1", &[9u8; 32]).await,
        StatusCode::NO_CONTENT
    );

    let (status, body) = app.call(Method::GET, Some("token-alice"), None).await;
    assert_eq!(status, StatusCode::OK);
    let got: RecoveryKey = serde_json::from_value(body).unwrap();
    assert_eq!(
        got,
        RecoveryKey {
            key_id: "kid1".into(),
            key: B64.encode([9u8; 32])
        }
    );
}

#[tokio::test]
async fn put_overwrites_previous_key() {
    let app = app().await;
    app.put("token-alice", "kid1", &[1u8; 32]).await;
    app.put("token-alice", "kid2", &[2u8; 32]).await;
    let (_, body) = app.call(Method::GET, Some("token-alice"), None).await;
    assert_eq!(body["key_id"], "kid2");
    assert_eq!(body["key"], B64.encode([2u8; 32]));
}

#[tokio::test]
async fn users_are_isolated() {
    let app = app().await;
    app.put("token-alice", "kid-alice", &[1u8; 32]).await;
    assert_eq!(
        app.call(Method::GET, Some("token-bob"), None).await.0,
        StatusCode::NOT_FOUND
    );

    app.put("token-bob", "kid-bob", &[2u8; 32]).await;
    let (_, alice) = app.call(Method::GET, Some("token-alice"), None).await;
    assert_eq!(alice["key_id"], "kid-alice");
}

#[tokio::test]
async fn stored_key_is_encrypted_at_rest() {
    let app = app().await;
    app.put("token-alice", "kid", &[5u8; 32]).await;
    let stored = app
        .state
        .store
        .get("@alice:localhost")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.key_id, "kid");
    assert!(
        !stored.ciphertext.windows(32).any(|w| w == [5u8; 32]),
        "la clé ne doit pas apparaître en clair"
    );
}

#[tokio::test]
async fn row_moved_to_another_user_cannot_be_read() {
    let app = app().await;
    app.put("token-alice", "kid", &[5u8; 32]).await;
    // Simule une manipulation en base : la ligne d'alice recopiée pour mallory
    let stolen = app
        .state
        .store
        .get("@alice:localhost")
        .await
        .unwrap()
        .unwrap();
    app.state
        .store
        .put("@mallory:localhost", stolen)
        .await
        .unwrap();
    assert_eq!(
        app.call(Method::GET, Some("token-mallory"), None).await.0,
        StatusCode::INTERNAL_SERVER_ERROR
    );
}

#[tokio::test]
async fn put_rejects_invalid_body() {
    let app = app().await;
    assert_eq!(
        app.put("token-alice", "kid", &[1u8; 16]).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        app.put("token-alice", "", &[1u8; 32]).await,
        StatusCode::BAD_REQUEST
    );
    let (status, _) = app
        .call(
            Method::PUT,
            Some("token-alice"),
            Some(serde_json::json!({ "key_id": "kid", "key": "%%%" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Rien n'a été enregistré
    assert_eq!(
        app.call(Method::GET, Some("token-alice"), None).await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn put_requires_auth_even_with_valid_body() {
    let app = app().await;
    assert_eq!(
        app.put("token-revoked", "kid", &[1u8; 32]).await,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn delete_removes_key() {
    let app = app().await;
    app.put("token-alice", "kid", &[1u8; 32]).await;
    assert_eq!(
        app.call(Method::DELETE, Some("token-alice"), None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        app.call(Method::GET, Some("token-alice"), None).await.0,
        StatusCode::NOT_FOUND
    );
}
