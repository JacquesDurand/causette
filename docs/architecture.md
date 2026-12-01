# Architecture et flux de Causette

Ce document explique **comment les pièces s'emboîtent** et **pourquoi le chiffrement reste invisible** pour l'utilisateur.
Il décrit l'état du spike (novembre 2026) ; les points encore ouverts sont signalés par ⚠️.

Sommaire :

1. [Vue d'ensemble des composants](#1-vue-densemble-des-composants)
2. [Connexion (OIDC via MAS)](#2-connexion-oidc-via-mas)
3. [Les clés de chiffrement et qui protège quoi](#3-les-clés-de-chiffrement-et-qui-protège-quoi)
4. [Mise en place du chiffrement au démarrage](#4-mise-en-place-du-chiffrement-au-démarrage)
5. [Premier appareil d'un compte](#5-premier-appareil-dun-compte)
6. [Nouvel appareil : restauration via le séquestre](#6-nouvel-appareil--restauration-via-le-séquestre)
7. [Envoi et réception d'un message chiffré](#7-envoi-et-réception-dun-message-chiffré)
8. [Cycle de vie de la session](#8-cycle-de-vie-de-la-session)
9. [Modèle de menace : qui peut lire quoi](#9-modèle-de-menace--qui-peut-lire-quoi)

---

## 1. Vue d'ensemble des composants

Une **instance par organisation**. Chaque instance comprend un homeserver Matrix (Synapse), un service d'authentification (MAS),
notre service de séquestre, et une base Postgres partagée (une base logique par service).
Le client est une application web (React + `matrix-js-sdk`, chiffrement en Rust compilé en WASM), destinée à être empaquetée avec Capacitor pour mobile.

```mermaid
flowchart LR
    subgraph Appareil["Appareil de l'utilisateur"]
        UI["Interface React"]
        SDK["matrix-js-sdk"]
        WASM["Crypto Rust (WASM)<br/>matrix-sdk-crypto"]
        IDB[("IndexedDB<br/>clés de l'appareil,<br/>sessions Megolm")]
        LS[("localStorage<br/>jetons OIDC")]
        UI --> SDK --> WASM --> IDB
        SDK --> LS
    end

    subgraph Instance["Instance de l'organisation (docker compose)"]
        MAS["MAS<br/>authentification OIDC<br/>:8080"]
        SYN["Synapse<br/>homeserver Matrix<br/>:8008"]
        ESC["Séquestre (Rust)<br/>:8090"]
        PG[("Postgres<br/>bases : synapse, mas, escrow")]
        SYN <-->|"introspection des jetons<br/>(secret partagé)"| MAS
        ESC -->|"whoami<br/>(vérifie le jeton)"| SYN
        MAS --> PG
        SYN --> PG
        ESC --> PG
    end

    SDK -->|"API client-serveur Matrix<br/>(sync, messages, clés)"| SYN
    UI -.->|"redirection navigateur :<br/>page de connexion"| MAS
    SDK -->|"échange du code,<br/>rafraîchissement des jetons"| MAS
    SDK -->|"dépôt / lecture<br/>de la clé de récupération"| ESC
```

| Composant | Rôle | Ce qu'il voit / stocke |
|---|---|---|
| **MAS** | Comptes, mots de passe, sessions, émission des jetons OAuth 2.0 | Identifiants (mot de passe haché en argon2id), sessions navigateur, jetons |
| **Synapse** | Salons, événements, synchronisation, clés publiques, sauvegarde des clés | Métadonnées (qui parle à qui, quand), **messages chiffrés**, secrets chiffrés |
| **Séquestre** | Garde la clé du coffre de secrets de chaque utilisateur | Clé du coffre, chiffrée avec la clé serveur |
| **Client** | Toute la cryptographie de bout en bout | Seul endroit où les messages existent en clair |

---

## 2. Connexion (OIDC via MAS)

Le client ne voit **jamais le mot de passe** : la saisie se fait sur une page servie par MAS.
Le flux est un *authorization code flow* OAuth 2.0 avec **PKCE** (le client prouve qu'il est bien celui qui a lancé la connexion, sans secret client).
L'identifiant d'appareil Matrix est choisi par le client et transmis dans le *scope*.

```mermaid
sequenceDiagram
    autonumber
    actor U as Utilisateur
    participant C as Client web
    participant S as Synapse
    participant M as MAS

    U->>C: « Se connecter »
    C->>S: GET /_matrix/client/v1/auth_metadata
    S-->>C: émetteur = MAS, URLs authorize / token / registration

    alt Premier passage de ce client sur cette instance
        C->>M: POST /oauth2/registration (nom, redirect_uri)
        M-->>C: client_id (mis en cache localement)
    end

    Note over C: Génère state, code_verifier,<br/>device_id. Les garde en sessionStorage.
    C->>U: Redirection vers MAS<br/>(client_id, scope incl. device_id,<br/>code_challenge = SHA-256(verifier), state)
    U->>M: Identifiant + mot de passe
    M->>U: Écran de consentement ⚠️ à supprimer
    U->>M: Continuer
    M->>C: Redirection vers l'appli : #code=…&state=…

    Note over C: Vérifie que state correspond<br/>(protection CSRF), puis efface l'URL
    C->>M: POST /oauth2/token (code, code_verifier)
    M-->>C: access_token (~5 min) + refresh_token
    C->>S: GET /account/whoami
    S->>M: introspection du jeton
    M-->>S: valide, utilisateur @alice, appareil DEVICE
    S-->>C: user_id, device_id
    Note over C: Session enregistrée (localStorage)
```

**Rafraîchissement.** Le jeton d'accès vit environ 5 minutes. Le SDK le renouvelle tout seul avec le jeton de rafraîchissement, qui est **à usage unique** : MAS en délivre un nouveau à chaque fois.
Si un jeton de rafraîchissement déjà utilisé est présenté à nouveau, MAS considère la session comme compromise et la révoque.

> ⚠️ Conséquence observée : deux onglets ouverts sur la même session rafraîchissent en parallèle avec le même jeton, et la session est tuée. Il faudra un verrou entre onglets (Web Locks API).

---

## 3. Les clés de chiffrement et qui protège quoi

C'est le schéma le plus important : il explique pourquoi **une seule clé**, celle du coffre de secrets, suffit à tout restaurer sur un nouvel appareil.

```mermaid
flowchart TB
    subgraph Sequestre["Séquestre"]
        MK["Clé serveur<br/>(fichier .secrets/escrow_key)"]
        EK["Clé du coffre, scellée<br/>AES-256-GCM, liée à l'user_id"]
        MK -->|chiffre| EK
    end

    SSSS["🔑 Clé du coffre de secrets<br/>(SSSS, 32 octets)<br/>la « clé de récupération »"]
    EK -.->|"déchiffrée à la demande<br/>pour son propriétaire"| SSSS

    subgraph Coffre["Coffre de secrets · Synapse"]
        CSM["Clé privée maîtresse<br/>(master)"]
        CSS["Clé privée d'auto-signature<br/>(self-signing)"]
        CSU["Clé privée de signature<br/>des autres (user-signing)"]
        BK["Clé privée de la sauvegarde"]
    end
    SSSS -->|chiffre| CSM & CSS & CSU & BK

    subgraph Sauvegarde["Sauvegarde · Synapse"]
        MS["Sessions Megolm<br/>de tous les salons"]
    end
    BK -->|"déchiffre<br/>(chiffrement asymétrique :<br/>tout appareil peut y ajouter)"| MS

    subgraph Appareil["Appareil"]
        DK["Clés d'appareil<br/>(Olm : identité + clés à usage unique)"]
    end
    CSS -->|"signe : « cet appareil est à moi »"| DK
    CSM -->|signe| CSS & CSU

    MS -->|"déchiffrent"| MSG["💬 Messages des salons"]
```

À retenir :

- **Messages** : chiffrés avec des sessions **Megolm**, une par expéditeur et par salon, renouvelées régulièrement et à chaque départ d'un membre.
- **Partage des sessions Megolm** : elles sont envoyées à chaque appareil destinataire dans un canal **Olm**, chiffré d'appareil à appareil (voir §7).
- **Sauvegarde** : chaque appareil y verse les sessions Megolm qu'il connaît. Elle est chiffrée avec la clé *publique* de sauvegarde ; il faut la clé *privée* pour la relire.
- **Cross-signing** : la clé d'auto-signature signe chaque appareil de l'utilisateur. Les autres utilisateurs font alors confiance à tous ses appareils sans vérification manuelle.
- **Coffre de secrets** (stocké chiffré dans les *account data* de Synapse) : il range toutes les clés privées ci-dessus sur le serveur, chiffrées par **une seule clé**. Qui détient cette clé peut reconstituer l'identité et relire l'historique.
- **Séquestre** : c'est ce qui rend cette clé invisible. Au lieu de demander à l'utilisateur de la noter, on la confie à l'instance.

---

## 4. Mise en place du chiffrement au démarrage

À chaque démarrage, après la première synchronisation, `ensureEncryption` détermine la situation et agit **sans jamais rien demander à l'utilisateur**.

```mermaid
flowchart TD
    A([Démarrage du client]) --> B{"Le compte a-t-il des clés<br/>de cross-signing publiées ?"}

    B -->|Non| N1["Premier appareil du compte :<br/>créer cross-signing, coffre de secrets,<br/>sauvegarde des clés"]
    N1 --> N2["Déposer la clé du coffre au séquestre<br/>et ATTENDRE la confirmation"]
    N2 --> R([Prêt])

    B -->|Oui| C{"Cet appareil est-il déjà<br/>signé et de confiance ?"}

    C -->|Non| D{"Le séquestre a-t-il<br/>une clé pour ce compte ?"}
    D -->|Oui| D1["Ouvrir le coffre avec la clé,<br/>importer les clés de signature,<br/>signer cet appareil,<br/>charger la clé de sauvegarde"]
    D1 --> BK
    D -->|Non| NR(["needs-recovery<br/>⚠️ parcours « tout perdu » à faire"])

    C -->|Oui| E{"Le séquestre a-t-il<br/>une clé pour ce compte ?"}
    E -->|Oui| BK
    E -->|Non| F{"Cet appareil détient-il en local<br/>toutes les clés privées<br/>+ la clé de sauvegarde ?"}
    F -->|Oui| F1["Auto-réparation :<br/>nouvelle clé de coffre, y ranger les secrets,<br/>déposer la clé au séquestre<br/>(la sauvegarde existante est conservée)"]
    F1 --> BK
    F -->|Non| F2["Ne toucher à rien<br/>(avertissement en console)"]
    F2 --> BK

    BK["Activer la sauvegarde des clés"] --> RS["Restaurer l'historique<br/>en tâche de fond"]
    RS --> R
```

Deux garde-fous importants, couverts par les tests :

- On **ne recrée jamais** une identité ou une sauvegarde existante, ce qui rendrait l'historique illisible.
- Au premier appareil, on **attend** que le séquestre ait confirmé le dépôt. Sinon on pourrait se retrouver avec un compte dont la clé n'existe nulle part.

---

## 5. Premier appareil d'un compte

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant W as Crypto (WASM)
    participant S as Synapse
    participant E as Séquestre

    C->>W: bootstrapCrossSigning
    W->>W: génère les 3 clés de cross-signing
    W->>S: POST /keys/device_signing/upload
    Note right of S: Premier envoi accepté sans<br/>ré-authentification (MSC3967)
    W->>S: POST /keys/signatures/upload (signe cet appareil)

    C->>W: bootstrapSecretStorage (nouveau coffre + nouvelle sauvegarde)
    W->>W: génère la clé du coffre (32 octets aléatoires)
    W-->>C: callback cacheSecretStorageKey(id, clé)
    C->>E: PUT /v1/recovery-key (Bearer jeton Matrix)
    E->>S: GET /account/whoami
    S-->>E: @alice
    E->>E: scelle (AES-256-GCM, AAD = @alice) puis stocke
    E-->>C: 204
    W->>S: account data : description de la clé + clé par défaut
    W->>S: account data : clés privées chiffrées par la clé du coffre
    W->>S: POST /room_keys/version (nouvelle sauvegarde, clé publique)
    W->>S: account data : clé privée de sauvegarde chiffrée
    C->>C: attend la fin du dépôt au séquestre ✔
```

---

## 6. Nouvel appareil : restauration via le séquestre

C'est le parcours qui remplace habituellement « vérifiez cette session » ou « saisissez votre clé de récupération ».

```mermaid
sequenceDiagram
    autonumber
    actor U as Alice (nouveau téléphone)
    participant C as Client
    participant W as Crypto (WASM)
    participant S as Synapse
    participant E as Séquestre

    U->>C: se connecte (voir §2)
    Note over W: Nouvelles clés d'appareil (Olm),<br/>pas encore signées
    C->>S: le compte a des clés de cross-signing ? → oui
    C->>W: cet appareil est de confiance ? → non
    C->>E: GET /v1/recovery-key (Bearer jeton)
    E->>S: whoami → @alice
    E-->>C: clé du coffre (déchiffrée pour @alice)
    C->>W: bootstrapCrossSigning
    W->>S: lit les clés privées chiffrées (account data)
    W->>W: déchiffre avec la clé du coffre
    W->>S: signe ce nouvel appareil
    Note over S: Les autres membres voient<br/>désormais cet appareil comme fiable
    C->>W: charger la clé privée de sauvegarde depuis le coffre
    C->>S: GET /room_keys/keys (sauvegarde)
    W->>W: déchiffre et importe les sessions Megolm
    Note over U,C: Tout l'historique est lisible.<br/>Aucun écran affiché.
```

---

## 7. Envoi et réception d'un message chiffré

Ce schéma explique aussi **pourquoi un membre ne lit pas les messages envoyés avant d'avoir un appareil**, cas rencontré pendant le spike.

```mermaid
sequenceDiagram
    autonumber
    participant A as Appareil d'Alice
    participant S as Synapse
    participant B as Appareil de Bob

    Note over A: Alice écrit dans « Bureau »
    A->>S: POST /keys/query (appareils des membres du salon)
    S-->>A: liste des appareils + signatures de cross-signing
    A->>S: POST /keys/claim (clés Olm à usage unique)
    A->>A: crée ou réutilise sa session Megolm sortante
    A->>S: PUT /sendToDevice : session Megolm chiffrée en Olm,<br/>une copie par appareil destinataire
    A->>S: PUT /send : message chiffré en Megolm
    A->>S: dépose la session Megolm dans la sauvegarde
    S-->>B: /sync : to-device (session Megolm) + message chiffré
    B->>B: déchiffre la session (Olm) puis le message (Megolm)
```

Les sessions Megolm sont partagées **avec les appareils qui existent au moment de l'envoi**. Dans le spike, Alice a écrit avant que Bob ne se soit jamais connecté : Bob n'avait aucun appareil, donc rien à qui envoyer la clé.
Ses messages suivants, eux, étaient lisibles.

> ⚠️ Piste : MSC4268 (partage de l'historique à l'invitation). L'appareil qui invite transmet les clés des messages passés au nouvel invité. À évaluer dans le SDK.

Côté interface, un message indéchiffrable n'affiche jamais « Unable to decrypt » mais un texte rassurant.

---

## 8. Cycle de vie de la session

Les bases IndexedDB du SDK ne peuvent pas être supprimées tant que le client tourne. On passe donc par un **rechargement de page avec nettoyage au démarrage**.

```mermaid
stateDiagram-v2
    [*] --> Démarrage
    Démarrage --> Nettoyage: marqueur « à nettoyer » présent
    Nettoyage --> Accueil: suppression des bases IndexedDB du SDK<br/>et des clés locales<br/>(message si session expirée)
    Démarrage --> RetourConnexion: URL contient #code / #error
    RetourConnexion --> Synchro: code échangé, session enregistrée
    RetourConnexion --> Accueil: annulation / state invalide
    Démarrage --> Synchro: session enregistrée
    Démarrage --> Accueil: aucune session
    Accueil --> MAS: « Se connecter »
    MAS --> RetourConnexion
    Synchro --> Chiffrement: première synchro OK
    Chiffrement --> Prête: ensureEncryption (§4)
    Prête --> Prête: rafraîchissement des jetons
    Prête --> Déconnexion: « Se déconnecter »
    Déconnexion --> Rechargement: révocation (3 s max),<br/>arrêt du client, marqueur posé
    Prête --> Rechargement: jeton révoqué / refresh refusé<br/>(événement SessionLoggedOut)
    Synchro --> Rechargement: idem
    Rechargement --> Démarrage
```

> ⚠️ La déconnexion ne ferme pas encore la session **navigateur** de MAS. Sur un ordinateur partagé, le suivant pourrait se reconnecter sans mot de passe.

---

## 9. Modèle de menace : qui peut lire quoi

Hypothèse retenue pour le MVP : **l'administrateur de l'instance est de confiance**. C'est ce qui permet le séquestre, et donc l'absence totale de gestion de clés pour l'utilisateur.

| Acteur | Messages | Métadonnées (qui, quand, quels salons) | Commentaire |
|---|---|---|---|
| Quelqu'un sur le réseau | ❌ | ❌ | TLS en production |
| Vol / fuite de la base Synapse seule | ❌ | ✅ | Messages et secrets chiffrés de bout en bout |
| Vol de la base du séquestre seule | ❌ | ❌ | Clés scellées avec la clé serveur |
| Vol de la base **et** de la clé serveur du séquestre **et** de la base Synapse | ✅ | ✅ | Clé du coffre → secrets → sauvegarde → historique |
| **Administrateur de l'instance** | ✅ (en théorie) | ✅ | Il a tout ce qu'il faut. Assumé dans le MVP, à dire clairement aux utilisateurs |
| Membre exclu d'un groupe | ❌ pour les messages suivants | — | Nouvelle session Megolm après son départ ⚠️ à vérifier |
| Personne non invitée | ❌ | ❌ | Salons privés, sur invitation |

Pour retirer l'administrateur du périmètre de confiance plus tard, il suffira de remplacer `EscrowRecoveryProvider` par un fournisseur dont le secret ne quitte jamais l'utilisateur, par exemple une passkey avec l'extension WebAuthn PRF. Le reste du flux (§4 à §6) ne change pas : c'est le rôle de l'interface `RecoveryProvider`.
