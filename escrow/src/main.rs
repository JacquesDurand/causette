use std::{env, net::SocketAddr, sync::Arc};

use anyhow::Context;
use axum::http::HeaderValue;
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use escrow::{AppState, cipher::KeyCipher, router, store::PgKeyStore};
use sqlx::postgres::PgPoolOptions;

fn required_env(name: &str) -> anyhow::Result<String> {
    env::var(name).with_context(|| format!("variable d'environnement {name} manquante"))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(env::var("RUST_LOG").unwrap_or_else(|_| "info,tower_http=info".into()))
        .init();

    let database_url = required_env("DATABASE_URL")?;
    let homeserver = required_env("HOMESERVER_URL")?
        .trim_end_matches('/')
        .to_owned();
    let key_file = required_env("ESCROW_KEY_FILE")?;
    let bind: SocketAddr = env::var("BIND_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8090".into())
        .parse()?;
    let origins = env::var("ALLOWED_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .filter(|o| !o.is_empty())
        .map(HeaderValue::from_str)
        .collect::<Result<Vec<_>, _>>()?;

    let master_key = B64
        .decode(
            std::fs::read_to_string(&key_file)
                .context("lecture de la clé serveur")?
                .trim(),
        )
        .context("clé serveur : base64 invalide")?;
    let cipher = KeyCipher::new(&master_key)?;

    // Route admin (service accueil) : activée seulement si un secret est fourni.
    let admin_secret = match env::var("ADMIN_SECRET_FILE") {
        Ok(path) => {
            let secret = std::fs::read_to_string(&path)
                .context("lecture du secret admin")?
                .trim()
                .as_bytes()
                .to_vec();
            anyhow::ensure!(
                secret.len() >= 32,
                "secret admin trop court (32 caractères minimum)"
            );
            Some(secret)
        }
        Err(_) => None,
    };
    tracing::info!(
        enabled = admin_secret.is_some(),
        "route admin d'effacement des clés"
    );

    let store = PgKeyStore(
        PgPoolOptions::new()
            .max_connections(5)
            .connect(&database_url)
            .await?,
    );
    store.migrate().await?;

    let state = Arc::new(AppState {
        store,
        cipher,
        http: reqwest::Client::new(),
        homeserver,
        admin_secret,
    });
    tracing::info!(%bind, "service de séquestre démarré");
    let listener = tokio::net::TcpListener::bind(bind).await?;
    axum::serve(listener, router(state, origins)).await?;
    Ok(())
}
