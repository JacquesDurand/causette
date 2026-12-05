use std::{env, net::SocketAddr, sync::Arc};

use accueil::{
    AppState, INVITE_TTL_SECS,
    bot::{Bot, BotConfig},
    escrow::EscrowClient,
    mas::MasClient,
    router,
    store::PgInvitationStore,
};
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

    let escrow_url = required_env("ESCROW_URL")?;
    let escrow_secret = std::fs::read_to_string(required_env("ESCROW_ADMIN_SECRET_FILE")?)
        .context("lecture du secret admin du séquestre")?
        .trim()
        .to_owned();
    anyhow::ensure!(!escrow_secret.is_empty(), "secret admin du séquestre vide");

    let store = PgInvitationStore(
        PgPoolOptions::new()
            .max_connections(5)
            .connect(&database_url)
            .await?,
    );
    store.migrate().await?;

    let defaults = BotConfig::default();
    let bot = Bot::new(BotConfig {
        username: env::var("BOT_USERNAME").unwrap_or(defaults.username),
        display_name: env::var("BOT_DISPLAY_NAME").unwrap_or(defaults.display_name),
        group_name: env::var("COMMON_GROUP_NAME").unwrap_or(defaults.group_name),
    });
    anyhow::ensure!(
        accueil::valid_username(&bot.config().username),
        "BOT_USERNAME invalide"
    );

    let http = reqwest::Client::new();
    let state = Arc::new(AppState {
        store,
        mas: MasClient::new(http.clone(), &mas_url, &client_id, &client_secret),
        escrow: Some(EscrowClient::new(http.clone(), &escrow_url, &escrow_secret)),
        http,
        homeserver,
        invite_ttl_secs: INVITE_TTL_SECS,
        bot: Some(bot),
    });

    // Robot et groupe commun : mise en place au démarrage, puis reprise périodique (MAS ou Synapse
    // peuvent ne pas être prêts, et des invitations peuvent être restées en attente). Un échec ne
    // bloque pas le service : les invitations de compte n'en dépendent pas.
    let background = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            tick.tick().await;
            accueil::members::flush_erasures(&background).await;
            if let Some(bot) = &background.bot {
                bot.maintain(&background).await;
            }
        }
    });
    tracing::info!(%bind, "service accueil démarré");
    let listener = tokio::net::TcpListener::bind(bind).await?;
    axum::serve(listener, router(state, origins)).await?;
    Ok(())
}
