//! Test du stockage Postgres. Ignoré en local si TEST_DATABASE_URL n'est pas défini (obligatoire en CI), par ex. :
//! TEST_DATABASE_URL=postgresql://causette:causette@localhost:5432/accueil_test cargo test

use accueil::store::{CancelOutcome, InvitationStore, PgInvitationStore, ReserveError};

#[tokio::test]
async fn pg_store_lifecycle_and_concurrent_reservation() {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        // En CI, un test ignoré en silence serait un faux vert.
        assert!(
            std::env::var_os("CI").is_none(),
            "TEST_DATABASE_URL doit être défini en CI"
        );
        eprintln!("TEST_DATABASE_URL absent : test Postgres ignoré");
        return;
    };
    let store = PgInvitationStore(sqlx::PgPool::connect(&url).await.unwrap());
    store.migrate().await.unwrap();
    store.migrate().await.unwrap(); // idempotent

    let run = std::process::id();
    let hash = |n: &str| format!("pg-test-{run}-{n}").into_bytes();
    let now = 1_000_000;

    // création, liste, vérification
    let inv = store
        .create(&hash("a"), "@admin:localhost", now, now + 1000)
        .await
        .unwrap();
    assert!(
        store
            .list_pending(now)
            .await
            .unwrap()
            .iter()
            .any(|i| i.id == inv.id)
    );
    assert!(store.check(&hash("a"), now).await.unwrap().is_ok());
    assert_eq!(
        store.check(&hash("zz"), now).await.unwrap().unwrap_err(),
        ReserveError::NotFound
    );

    // réservation : une seule gagnante parmi 8 concurrentes
    let store = std::sync::Arc::new(store);
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let store = store.clone();
        let h = hash("a");
        tasks.push(tokio::spawn(async move {
            store.reserve(&h, now).await.unwrap()
        }));
    }
    let mut won = 0;
    for t in tasks {
        match t.await.unwrap() {
            Ok(_) => won += 1,
            Err(e) => assert_eq!(e, ReserveError::InProgress),
        }
    }
    assert_eq!(won, 1);

    // libérée : reprenable ; réservation abandonnée : reprenable après le délai
    store.release(inv.id).await.unwrap();
    assert!(store.reserve(&hash("a"), now).await.unwrap().is_ok());
    assert_eq!(
        store
            .reserve(&hash("a"), now + 5)
            .await
            .unwrap()
            .unwrap_err(),
        ReserveError::InProgress
    );
    assert!(
        store.reserve(&hash("a"), now + 120).await.unwrap().is_ok(),
        "réservation périmée"
    );

    // compte en attente, puis utilisation
    store
        .set_pending(inv.id, Some(("01USER", "marie")))
        .await
        .unwrap();
    store.complete(inv.id, now + 10, "marie").await.unwrap();
    assert_eq!(
        store
            .reserve(&hash("a"), now + 10)
            .await
            .unwrap()
            .unwrap_err(),
        ReserveError::Used
    );
    assert!(
        !store
            .list_pending(now)
            .await
            .unwrap()
            .iter()
            .any(|i| i.id == inv.id)
    );
    assert_eq!(
        store.cancel(inv.id, now).await.unwrap(),
        CancelOutcome::Used
    );

    // expiration et annulation
    let b = store
        .create(&hash("b"), "@admin:localhost", now, now + 100)
        .await
        .unwrap();
    assert_eq!(
        store
            .reserve(&hash("b"), now + 100)
            .await
            .unwrap()
            .unwrap_err(),
        ReserveError::Expired
    );
    assert_eq!(
        store.cancel(b.id, now).await.unwrap(),
        CancelOutcome::Cancelled {
            pending_user_id: None
        }
    );
    assert_eq!(
        store.reserve(&hash("b"), now).await.unwrap().unwrap_err(),
        ReserveError::Cancelled
    );
    assert_eq!(
        store.cancel(i64::MAX, now).await.unwrap(),
        CancelOutcome::NotFound
    );
}
