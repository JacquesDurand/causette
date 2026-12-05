-- Compte robot « Causette » et groupe commun de l'organisation (une ligne chacun au plus).
-- Aucun jeton n'est stocké : la session personnelle MAS du robot est identifiée par son id, et son
-- jeton (secret, de courte durée) ne vit qu'en mémoire du service, renouvelé via `regenerate`.
CREATE TABLE robot (
    singleton   BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    mas_user_id TEXT NOT NULL,
    session_id  TEXT NOT NULL
);

CREATE TABLE groupe_commun (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    room_id   TEXT NOT NULL,
    -- nom actuel du groupe, pour détecter un changement de configuration
    name      TEXT NOT NULL
);

-- Personnes dont l'invitation dans le groupe commun n'a pas (encore) réussi : reprise au
-- démarrage, périodiquement et après chaque inscription. Supprimée dès que l'invitation a réussi.
CREATE TABLE invitations_groupe_en_attente (
    username   TEXT PRIMARY KEY,
    created_at BIGINT NOT NULL
);
