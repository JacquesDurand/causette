use std::{env, net::SocketAddr, sync::Arc};

use accueil::{AppState, INVITE_TTL_SECS, mas::MasClient, router, store::PgInvitationStore};
use anyhow::Context;
use axum::http::HeaderValue;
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
    let mas_url = required_env("MAS_URL")?;
    let client_id = required_env("MAS_CLIENT_ID")?;
    let secret_file = required_env("MAS_CLIENT_SECRET_FILE")?;
    let bind: SocketAddr = env::var("BIND_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8091".into())
        .parse()?;
    let origins = env::var("ALLOWED_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .filter(|o| !o.is_empty())
        .map(HeaderValue::from_str)
        .collect::<Result<Vec<_>, _>>()?;

    let client_secret = std::fs::read_to_string(&secret_file)
        .context("lecture du secret du client MAS")?
        .trim()
        .to_owned();

    let store = PgInvitationStore(
        PgPoolOptions::new()
            .max_connections(5)
            .connect(&database_url)
            .await?,
    );
    store.migrate().await?;

    let http = reqwest::Client::new();
    let state = Arc::new(AppState {
        store,
        mas: MasClient::new(http.clone(), &mas_url, &client_id, &client_secret),
        http,
        homeserver,
        invite_ttl_secs: INVITE_TTL_SECS,
    });
    tracing::info!(%bind, "service accueil démarré");
    let listener = tokio::net::TcpListener::bind(bind).await?;
    axum::serve(listener, router(state, origins)).await?;
    Ok(())
}
