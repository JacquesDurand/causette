-- Invitations à rejoindre l'organisation. Dates en secondes Unix (UTC).
CREATE TABLE invitations (
    id               BIGSERIAL PRIMARY KEY,
    -- SHA-256 du jeton : le jeton en clair n'est jamais stocké
    token_hash       BYTEA NOT NULL UNIQUE,
    created_by       TEXT NOT NULL,
    created_at       BIGINT NOT NULL,
    expires_at       BIGINT NOT NULL,
    cancelled_at     BIGINT,
    -- utilisation en cours (réservation) : évite deux comptes pour une même invitation
    reserved_at      BIGINT,
    used_at          BIGINT,
    username         TEXT,
    -- compte créé dans MAS mais sans mot de passe encore (mot de passe refusé) : repris au
    -- prochain essai avec le même identifiant
    pending_user_id  TEXT,
    pending_username TEXT
);
