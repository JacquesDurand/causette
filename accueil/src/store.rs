//! Stockage des invitations : Postgres en production, mémoire pour les tests.
//!
//! Les dates sont en secondes Unix. L'horloge est fournie par l'appelant (`now`).
//!
//! Une invitation passe par : créée -> (réservée -> utilisée) ou annulée ou expirée.
//! La **réservation** est ce qui garantit qu'une invitation ne crée qu'un compte : elle est prise
//! par un `UPDATE` conditionnel, donc un seul appel concurrent la gagne. Une réservation
//! abandonnée (plantage du service) redevient prenable après [`RESERVATION_TTL_SECS`].

use std::{future::Future, sync::Mutex};

use sqlx::PgPool;

/// Durée au-delà de laquelle une réservation sans suite est considérée comme abandonnée.
pub const RESERVATION_TTL_SECS: i64 = 120;

#[derive(Clone, Debug, PartialEq, Eq, sqlx::FromRow)]
pub struct Invitation {
    pub id: i64,
    pub token_hash: Vec<u8>,
    pub created_by: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub cancelled_at: Option<i64>,
    pub reserved_at: Option<i64>,
    pub used_at: Option<i64>,
    pub username: Option<String>,
    pub pending_user_id: Option<String>,
    pub pending_username: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ReserveError {
    NotFound,
    Used,
    Cancelled,
    Expired,
    /// Une autre utilisation est en cours.
    InProgress,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CancelOutcome {
    /// Annulée (ou déjà annulée). Contient le compte en attente de mot de passe, s'il y en a un.
    Cancelled {
        pending_user_id: Option<String>,
    },
    NotFound,
    Used,
}

/// Pourquoi une invitation n'est pas utilisable maintenant (None = utilisable).
pub fn unusable_reason(inv: &Invitation, now: i64) -> Option<ReserveError> {
    if inv.used_at.is_some() {
        Some(ReserveError::Used)
    } else if inv.cancelled_at.is_some() {
        Some(ReserveError::Cancelled)
    } else if inv.expires_at <= now {
        Some(ReserveError::Expired)
    } else if inv
        .reserved_at
        .is_some_and(|r| r > now - RESERVATION_TTL_SECS)
    {
        Some(ReserveError::InProgress)
    } else {
        None
    }
}

pub trait InvitationStore: Send + Sync + 'static {
    fn create(
        &self,
        token_hash: &[u8],
        created_by: &str,
        now: i64,
        expires_at: i64,
    ) -> impl Future<Output = anyhow::Result<Invitation>> + Send;
    /// Invitations ni utilisées, ni annulées, ni expirées.
    fn list_pending(
        &self,
        now: i64,
    ) -> impl Future<Output = anyhow::Result<Vec<Invitation>>> + Send;
    fn cancel(
        &self,
        id: i64,
        now: i64,
    ) -> impl Future<Output = anyhow::Result<CancelOutcome>> + Send;
    /// État d'une invitation sans la réserver (vérification publique).
    fn check(
        &self,
        token_hash: &[u8],
        now: i64,
    ) -> impl Future<Output = anyhow::Result<Result<Invitation, ReserveError>>> + Send;
    /// Réserve atomiquement l'invitation : un seul appelant concurrent obtient `Ok`.
    fn reserve(
        &self,
        token_hash: &[u8],
        now: i64,
    ) -> impl Future<Output = anyhow::Result<Result<Invitation, ReserveError>>> + Send;
    /// Marque l'invitation comme utilisée par `username`.
    fn complete(
        &self,
        id: i64,
        now: i64,
        username: &str,
    ) -> impl Future<Output = anyhow::Result<()>> + Send;
    /// Libère une réservation (l'utilisation a échoué, la personne peut réessayer).
    fn release(&self, id: i64) -> impl Future<Output = anyhow::Result<()>> + Send;
    /// Note le compte MAS créé mais encore sans mot de passe (ou l'efface avec `None`).
    fn set_pending(
        &self,
        id: i64,
        pending: Option<(&str, &str)>,
    ) -> impl Future<Output = anyhow::Result<()>> + Send;
}

pub struct PgInvitationStore(pub PgPool);

impl PgInvitationStore {
    pub async fn migrate(&self) -> anyhow::Result<()> {
        sqlx::migrate!("./migrations").run(&self.0).await?;
        Ok(())
    }

    async fn fetch(&self, token_hash: &[u8]) -> anyhow::Result<Option<Invitation>> {
        Ok(
            sqlx::query_as("SELECT * FROM invitations WHERE token_hash = $1")
                .bind(token_hash)
                .fetch_optional(&self.0)
                .await?,
        )
    }
}

impl InvitationStore for PgInvitationStore {
    async fn create(
        &self,
        token_hash: &[u8],
        created_by: &str,
        now: i64,
        expires_at: i64,
    ) -> anyhow::Result<Invitation> {
        Ok(sqlx::query_as(
            "INSERT INTO invitations (token_hash, created_by, created_at, expires_at)
             VALUES ($1, $2, $3, $4) RETURNING *",
        )
        .bind(token_hash)
        .bind(created_by)
        .bind(now)
        .bind(expires_at)
        .fetch_one(&self.0)
        .await?)
    }

    async fn list_pending(&self, now: i64) -> anyhow::Result<Vec<Invitation>> {
        Ok(sqlx::query_as(
            "SELECT * FROM invitations
             WHERE used_at IS NULL AND cancelled_at IS NULL AND expires_at > $1
             ORDER BY created_at DESC, id DESC",
        )
        .bind(now)
        .fetch_all(&self.0)
        .await?)
    }

    async fn cancel(&self, id: i64, now: i64) -> anyhow::Result<CancelOutcome> {
        let row: Option<Invitation> = sqlx::query_as(
            "UPDATE invitations SET cancelled_at = COALESCE(cancelled_at, $2)
             WHERE id = $1 AND used_at IS NULL RETURNING *",
        )
        .bind(id)
        .bind(now)
        .fetch_optional(&self.0)
        .await?;
        if let Some(inv) = row {
            return Ok(CancelOutcome::Cancelled {
                pending_user_id: inv.pending_user_id,
            });
        }
        let exists: Option<(i64,)> = sqlx::query_as("SELECT id FROM invitations WHERE id = $1")
            .bind(id)
            .fetch_optional(&self.0)
            .await?;
        Ok(if exists.is_some() {
            CancelOutcome::Used
        } else {
            CancelOutcome::NotFound
        })
    }

    async fn check(
        &self,
        token_hash: &[u8],
        now: i64,
    ) -> anyhow::Result<Result<Invitation, ReserveError>> {
        Ok(match self.fetch(token_hash).await? {
            None => Err(ReserveError::NotFound),
            Some(inv) => match unusable_reason(&inv, now) {
                // Une utilisation en cours reste « valable » pour la vérification.
                Some(ReserveError::InProgress) | None => Ok(inv),
                Some(e) => Err(e),
            },
        })
    }

    async fn reserve(
        &self,
        token_hash: &[u8],
        now: i64,
    ) -> anyhow::Result<Result<Invitation, ReserveError>> {
        let won: Option<Invitation> = sqlx::query_as(
            "UPDATE invitations SET reserved_at = $2
             WHERE token_hash = $1 AND used_at IS NULL AND cancelled_at IS NULL
               AND expires_at > $2 AND (reserved_at IS NULL OR reserved_at <= $3)
             RETURNING *",
        )
        .bind(token_hash)
        .bind(now)
        .bind(now - RESERVATION_TTL_SECS)
        .fetch_optional(&self.0)
        .await?;
        if let Some(inv) = won {
            return Ok(Ok(inv));
        }
        // Perdu : on cherche pourquoi (sans effet de bord).
        Ok(Err(match self.fetch(token_hash).await? {
            None => ReserveError::NotFound,
            Some(inv) => unusable_reason(&inv, now).unwrap_or(ReserveError::InProgress),
        }))
    }

    async fn complete(&self, id: i64, now: i64, username: &str) -> anyhow::Result<()> {
        sqlx::query(
            "UPDATE invitations
             SET used_at = $2, username = $3, reserved_at = NULL,
                 pending_user_id = NULL, pending_username = NULL
             WHERE id = $1 AND used_at IS NULL",
        )
        .bind(id)
        .bind(now)
        .bind(username)
        .execute(&self.0)
        .await?;
        Ok(())
    }

    async fn release(&self, id: i64) -> anyhow::Result<()> {
        sqlx::query("UPDATE invitations SET reserved_at = NULL WHERE id = $1 AND used_at IS NULL")
            .bind(id)
            .execute(&self.0)
            .await?;
        Ok(())
    }

    async fn set_pending(&self, id: i64, pending: Option<(&str, &str)>) -> anyhow::Result<()> {
        sqlx::query(
            "UPDATE invitations SET pending_user_id = $2, pending_username = $3 WHERE id = $1",
        )
        .bind(id)
        .bind(pending.map(|p| p.0))
        .bind(pending.map(|p| p.1))
        .execute(&self.0)
        .await?;
        Ok(())
    }
}

#[derive(Default)]
pub struct MemoryInvitationStore(pub Mutex<Vec<Invitation>>);

impl MemoryInvitationStore {
    fn with<R>(&self, f: impl FnOnce(&mut Vec<Invitation>) -> R) -> R {
        f(&mut self.0.lock().unwrap())
    }
}

impl InvitationStore for MemoryInvitationStore {
    async fn create(
        &self,
        token_hash: &[u8],
        created_by: &str,
        now: i64,
        expires_at: i64,
    ) -> anyhow::Result<Invitation> {
        Ok(self.with(|all| {
            let inv = Invitation {
                id: all.len() as i64 + 1,
                token_hash: token_hash.to_vec(),
                created_by: created_by.to_owned(),
                created_at: now,
                expires_at,
                cancelled_at: None,
                reserved_at: None,
                used_at: None,
                username: None,
                pending_user_id: None,
                pending_username: None,
            };
            all.push(inv.clone());
            inv
        }))
    }

    async fn list_pending(&self, now: i64) -> anyhow::Result<Vec<Invitation>> {
        Ok(self.with(|all| {
            let mut v: Vec<_> = all
                .iter()
                .filter(|i| i.used_at.is_none() && i.cancelled_at.is_none() && i.expires_at > now)
                .cloned()
                .collect();
            v.sort_by_key(|i| std::cmp::Reverse((i.created_at, i.id)));
            v
        }))
    }

    async fn cancel(&self, id: i64, now: i64) -> anyhow::Result<CancelOutcome> {
        Ok(self.with(|all| match all.iter_mut().find(|i| i.id == id) {
            None => CancelOutcome::NotFound,
            Some(i) if i.used_at.is_some() => CancelOutcome::Used,
            Some(i) => {
                i.cancelled_at.get_or_insert(now);
                CancelOutcome::Cancelled {
                    pending_user_id: i.pending_user_id.clone(),
                }
            }
        }))
    }

    async fn check(
        &self,
        token_hash: &[u8],
        now: i64,
    ) -> anyhow::Result<Result<Invitation, ReserveError>> {
        Ok(self.with(
            |all| match all.iter().find(|i| i.token_hash == token_hash) {
                None => Err(ReserveError::NotFound),
                Some(inv) => match unusable_reason(inv, now) {
                    Some(ReserveError::InProgress) | None => Ok(inv.clone()),
                    Some(e) => Err(e),
                },
            },
        ))
    }

    async fn reserve(
        &self,
        token_hash: &[u8],
        now: i64,
    ) -> anyhow::Result<Result<Invitation, ReserveError>> {
        Ok(self.with(
            |all| match all.iter_mut().find(|i| i.token_hash == token_hash) {
                None => Err(ReserveError::NotFound),
                Some(inv) => match unusable_reason(inv, now) {
                    Some(e) => Err(e),
                    None => {
                        inv.reserved_at = Some(now);
                        Ok(inv.clone())
                    }
                },
            },
        ))
    }

    async fn complete(&self, id: i64, now: i64, username: &str) -> anyhow::Result<()> {
        self.with(|all| {
            if let Some(i) = all.iter_mut().find(|i| i.id == id && i.used_at.is_none()) {
                i.used_at = Some(now);
                i.username = Some(username.to_owned());
                i.reserved_at = None;
                i.pending_user_id = None;
                i.pending_username = None;
            }
        });
        Ok(())
    }

    async fn release(&self, id: i64) -> anyhow::Result<()> {
        self.with(|all| {
            if let Some(i) = all.iter_mut().find(|i| i.id == id && i.used_at.is_none()) {
                i.reserved_at = None;
            }
        });
        Ok(())
    }

    async fn set_pending(&self, id: i64, pending: Option<(&str, &str)>) -> anyhow::Result<()> {
        self.with(|all| {
            if let Some(i) = all.iter_mut().find(|i| i.id == id) {
                i.pending_user_id = pending.map(|p| p.0.to_owned());
                i.pending_username = pending.map(|p| p.1.to_owned());
            }
        });
        Ok(())
    }
}
