//! Test du stockage Postgres. Ignoré en local si TEST_DATABASE_URL n'est pas défini (obligatoire en CI), par ex. :
//! TEST_DATABASE_URL=postgresql://causette:causette@localhost:5432/escrow_test cargo test

use escrow::store::{KeyStore, PgKeyStore, StoredKey};

#[tokio::test]
async fn pg_store_crud() {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        // En CI, un test ignoré en silence serait un faux vert.
        assert!(
            std::env::var_os("CI").is_none(),
            "TEST_DATABASE_URL doit être défini en CI"
        );
        eprintln!("TEST_DATABASE_URL absent : test Postgres ignoré");
        return;
    };
    let store = PgKeyStore(sqlx::PgPool::connect(&url).await.unwrap());
    store.migrate().await.unwrap();
    store.migrate().await.unwrap(); // idempotent

    let user = format!("@test-{}:localhost", std::process::id());
    let k1 = StoredKey {
        key_id: "k1".into(),
        nonce: vec![1; 12],
        ciphertext: vec![2; 48],
    };
    let k2 = StoredKey {
        key_id: "k2".into(),
        nonce: vec![3; 12],
        ciphertext: vec![4; 48],
    };

    assert_eq!(store.get(&user).await.unwrap(), None);
    store.put(&user, k1.clone()).await.unwrap();
    assert_eq!(store.get(&user).await.unwrap(), Some(k1));
    store.put(&user, k2.clone()).await.unwrap(); // upsert
    assert_eq!(store.get(&user).await.unwrap(), Some(k2));
    store.delete(&user).await.unwrap();
    assert_eq!(store.get(&user).await.unwrap(), None);
}
