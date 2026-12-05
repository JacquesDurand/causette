-- Personnes retirées de l'association dont l'entrée au séquestre n'a pas (encore) pu être effacée :
-- reprise périodique et après chaque retrait. Supprimée dès que l'effacement a réussi.
-- Contient seulement des identifiants Matrix, jamais de clé.
CREATE TABLE effacements_sequestre_en_attente (
    user_id    TEXT PRIMARY KEY,
    created_at BIGINT NOT NULL
);
