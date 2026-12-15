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
10. [Partage de l'historique avec les nouveaux membres](#10-partage-de-lhistorique-avec-les-nouveaux-membres)
11. [Service accueil : invitations et création des comptes](#11-service-accueil--invitations-et-création-des-comptes)
12. [Domaine produit : site statique](#12-domaine-produit--site-statique)

---

## 1. Vue d'ensemble des composants

Une **instance par organisation**. Chaque instance comprend un homeserver Matrix (Synapse), un service d'authentification (MAS),
notre service de séquestre, notre service d'accueil (invitations, création des comptes), et une base Postgres partagée (une base logique par service).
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
        ACC["Accueil (Rust)<br/>:8091"]
        PG[("Postgres<br/>bases : synapse, mas, escrow, accueil")]
        SYN <-->|"introspection des jetons<br/>(secret partagé)"| MAS
        ESC -->|"whoami<br/>(vérifie le jeton)"| SYN
        ACC -->|"whoami<br/>(vérifie le jeton)"| SYN
        ACC -->|"API admin<br/>(client_credentials)"| MAS
        ACC --> PG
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
| **Accueil** | Invitations et création des comptes (§11) | Invitations (jeton haché) ; détient seul le client admin de MAS |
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
    D -->|Non| NR(["needs-recovery<br/>écran Causette, puis réinitialisation<br/>après un clic (voir « Tout perdu » ci-dessous)"])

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

### Tout perdu : `needs-recovery` (issue #10)

Le compte a déjà une identité, mais cet appareil n'est pas de confiance et le séquestre n'a aucune clé : l'ancien historique est définitivement illisible ici, et sans nouvelle identité cet appareil ne serait pas reconnu par les autres membres (il ne recevrait pas les nouveaux messages). `ensureEncryption` ne fait rien d'autre que renvoyer `needs-recovery` : il n'écrase jamais rien. C'est la seule exception à la règle « ne jamais écraser une identité », et elle n'a lieu **qu'après un clic** de la personne.

1. `App` affiche à la place de la conversation l'écran `ResetEncryptionScreen` : « Vos anciens messages ne pourront pas être relus sur cet appareil. Les nouveaux fonctionneront normalement. », boutons « Continuer » et « Se déconnecter » (pas de « Plus tard »).
2. « Continuer » appelle `resetEncryptionIdentity` (fonction séparée, appelée uniquement depuis l'interface) : retrait de l'identifiant du coffre par défaut (l'ancien coffre est inutilisable et le SDK exigerait sa clé pour y ranger les nouvelles), puis `bootstrapCrossSigning({ setupNewCrossSigning: true, authUploadDeviceSigningKeys })`.
3. **Contrainte MAS** (vérifiée avec MAS 1.30) : remplacer une identité existante (`POST /keys/device_signing/upload`) est refusé en 401 tant que la personne n'a pas approuvé la réinitialisation dans MAS. La réponse contient `params["org.matrix.cross_signing_reset"].url` (sinon `params["m.oauth"].url`) : l'adresse de la page d'approbation, qui fait partie de l'interface React de MAS et ne peut pas être remplacée (elle est en français mais technique). La fonction renvoie alors `{ status: 'needs-approval', url }` (l'adresse n'est jamais codée en dur, et doit être en http(s)).
4. L'écran affiche l'étape « Dernière étape : confirmez sur la page qui va s’ouvrir. » avec « Ouvrir la page de confirmation » (nouvel onglet) et « C’est fait », qui rappelle la fonction. Encore refusé : l'étape reste, avec un message simple.
5. Une fois la nouvelle identité acceptée : `bootstrapSecretStorage` (nouveau coffre + nouvelle sauvegarde) et dépôt de la nouvelle clé au séquestre (`recovery.flush()`), comme pour un premier appareil. L'état passe à `ready` et le rattrapage d'historique démarre. Le nouveau coffre n'est créé qu'après l'acceptation, pour qu'un abandon pendant l'approbation laisse le compte dans le même état (toujours `needs-recovery`) et non avec une clé au séquestre qui ne correspond à rien.

Changement d'onglet ou déconnexion pendant la réinitialisation : `App` attend la fin de l'opération en cours avant d'arrêter le client, et n'affiche rien ni ne démarre de rattrapage ensuite.

Voies écartées pour l'instant : l'API GraphQL de MAS avec le jeton de l'appli (il faudrait `graphql.undocumented_oauth2_access` et un droit large `urn:mas:graphql:*`) ; l'approbation par un service serveur avec un accès administrateur (à revoir avec le back-office admin, #13). Pas d'alerte à l'administrateur pour l'instant.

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

La réponse retenue (partage de l'historique à l'invitation, et rattrapage à la première connexion) est décrite au [§10](#10-partage-de-lhistorique-avec-les-nouveaux-membres).

> La session Megolm n'est déposée dans la sauvegarde (étape 8) qu'après un délai aléatoire de 0 à 10 s (`RustBackupManager.maxBackupLoopStartDelayMillis` dans matrix-js-sdk). Un onglet fermé avant ce délai le rattrape à sa prochaine ouverture. Avant une déconnexion ou l'effacement d'une session expirée, le client attend donc l'événement `CryptoEvent.KeyBackupSessionsRemaining` à zéro, pendant 12 s au maximum (§8). Le SDK 45 n'expose pas d'API publique pour supprimer ce délai ou compter directement les sessions en attente.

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
    Déconnexion --> Rechargement: sauvegarde (12 s max), révocation (3 s max),<br/>arrêt du client, marqueur posé
    Prête --> Expiration: jeton révoqué / refresh refusé<br/>(événement SessionLoggedOut)
    Synchro --> Expiration: idem
    Expiration --> Rechargement: sauvegarde au mieux (12 s max),<br/>arrêt du client, marqueur posé
    Rechargement --> Démarrage
```

La déconnexion ne ferme pas la session **navigateur** de MAS : MAS 1.30 n'offre pas de déconnexion déclenchable par l'appli et ignore `prompt=login`. Sur un ordinateur partagé, deux garde-fous (#7) :

- la session MAS du navigateur expire après 5 à 20 min d'inactivité (`experimental.inactive_session_expiration`), sans toucher à la session de l'appli ;
- l'écran de consentement de MAS est remplacé par « C'est bien vous ? » (`infra/mas/templates/consent.html`), qui montre le compte déjà ouvert et propose « Non, ce n'est pas moi ».

---

## 9. Modèle de menace : qui peut lire quoi

Hypothèse retenue pour le MVP : **l'administrateur de l'instance est de confiance**. C'est ce qui permet le séquestre, et donc l'absence totale de gestion de clés pour l'utilisateur.

| Acteur | Messages | Métadonnées (qui, quand, quels salons) | Commentaire |
|---|---|---|---|
| Quelqu'un sur le réseau | ❌ | ❌ | TLS en production |
| Vol / fuite de la base Synapse seule | ❌ | ✅ | Messages et secrets chiffrés de bout en bout |
| Vol de la base du séquestre seule | ❌ | ❌ | Clés scellées avec la clé serveur |
| Vol de la base **et** de la clé serveur du séquestre **et** de la base Synapse | ✅ | ✅ | Clé du coffre → secrets → sauvegarde → historique |
| **Service accueil compromis** | ❌ (pas de clé de chiffrement) | ✅ | Pleins pouvoirs sur les comptes MAS (§11) : créer, bloquer, désactiver, changer un mot de passe, donc se connecter en tant que n'importe qui et lire l'historique que le séquestre remet à ce compte |
| **Séquestre : route admin** (`DELETE /v1/admin/recovery-key/{user_id}`) | — | — | Authentifiée par un secret partagé avec le service accueil (`ADMIN_SECRET_FILE`, comparaison en temps constant ; sans secret, route désactivée en 404). Elle ne sait qu'**effacer** : jamais lire, jamais écrire. Qui détient ce secret (donc **un accueil compromis**) peut effacer les entrées du séquestre : les personnes concernées perdent la restauration automatique de leur historique sur un nouvel appareil (écran « Vos anciens messages… », §4), mais aucune clé n'est divulguée. En production, ne pas exposer `/v1/admin/` par le proxy public |
| **Administrateur de l'instance** | ✅ (en théorie) | ✅ | Il a tout ce qu'il faut. Assumé dans le MVP, à dire clairement aux utilisateurs |
| Membre exclu d'un groupe | ❌ pour les messages suivants | — | Nouvelle session Megolm après son départ (vérifié en e2e, `depart.spec.ts`, §11) |
| **Membre retiré de l'association** | ❌ pour les messages suivants | — | Compte désactivé (sessions coupées, plus de connexion), départ de ses groupes, entrée du séquestre effacée, nouvelles clés de groupe (§11). Il garde ce qu'il avait déjà lu et les clés qu'il avait déjà reçues |
| Personne non invitée | ❌ | ❌ | Salons privés, sur invitation |
| **Nouveau membre invité** | ✅ historique antérieur | ✅ | Choix produit (§10) : partage de l'historique à l'invitation, comme pour un nouvel adhérent qui consulte les archives |

Pour retirer l'administrateur du périmètre de confiance plus tard, il suffira de remplacer `EscrowRecoveryProvider` par un fournisseur dont le secret ne quitte jamais l'utilisateur, par exemple une passkey avec l'extension WebAuthn PRF. Le reste du flux (§4 à §6) ne change pas : c'est le rôle de l'interface `RecoveryProvider`.

---

## 10. Partage de l'historique avec les nouveaux membres

Issues #12 (inviter dans un groupe existant) et #59 (messages envoyés avant la première connexion d'un membre).

### Décision produit

**Un nouveau membre lit l'historique du groupe**, sans réglage pour l'instant. C'est ce qu'attend une association : la personne qui rejoint le groupe « Adhérents » retrouve les échanges passés, comme on consulte des archives.

Ce qu'il faut éviter à tout prix, c'est l'entre-deux : des bulles « Ce message n'est pas encore lisible » font croire à une panne. Un message est donc soit lisible, soit absent, jamais illisible par construction.

> Plus tard, si une association le demande : une case à la création du groupe, « Les nouveaux membres voient les anciens messages », cochée par défaut. Décochée, le groupe passe en `history_visibility: joined` : le serveur n'envoie même pas les messages antérieurs à l'arrivée, et l'interface l'explique (« Vous voyez les messages envoyés depuis votre arrivée »). Utile pour un groupe « Bureau » ou une négociation en cours. Le réglage se fait **par groupe**, pas pour toute l'organisation. Hors périmètre aujourd'hui, mais rien ne doit l'empêcher : le code ci-dessous respecte déjà la visibilité de chaque groupe.

### Le mécanisme : MSC4268, déjà dans le SDK

matrix-js-sdk 45 implémente [MSC4268](https://github.com/matrix-org/matrix-spec-proposals/pull/4268) (partage de l'historique chiffré à l'invitation) :

- **côté invitant**, `client.invite(roomId, userId)` appelle `shareRoomHistoryWithUser` si la visibilité du groupe le permet (`shared`, ce qui est le cas de nos groupes). L'appareil télécharge les clés du groupe depuis la sauvegarde, en construit un « paquet », le chiffre et le dépose sur le serveur de médias, puis envoie la clé du paquet **aux appareils de l'invité** ;
- **côté invité**, `client.joinRoom` repère automatiquement l'invitant, marque le groupe « en attente d'un paquet » et importe le paquet reçu, **à condition qu'il vienne de l'invitant**. Toujours actif, rien à faire.

```mermaid
sequenceDiagram
    autonumber
    participant A as Appareil d'Alice (invitante)
    participant S as Synapse
    participant B as Appareil de Bob (invité)

    A->>S: télécharge les clés du groupe (sauvegarde)
    A->>A: construit et chiffre le paquet de clés
    A->>S: dépose le paquet chiffré (médias)
    A->>S: /keys/query Bob : appareils signés par son identité
    A->>S: sendToDevice : clé du paquet, une copie par appareil de Bob
    A->>S: invite Bob
    B->>S: rejoint le groupe
    B->>B: groupe « en attente d'un paquet » de la part d'Alice
    S-->>B: /sync : clé du paquet
    B->>S: télécharge le paquet, le déchiffre, importe les clés
    Note over B: historique lisible
```

### Ce qui manque aujourd'hui

1. **Causette n'utilise pas `client.invite`.** L'invitation se fait dans `createRoom({ invite })`, qui ne déclenche pas le partage, et il n'existe pas d'action pour inviter dans un groupe existant (#12).
2. **L'invité qui ne s'est jamais connecté ne reçoit rien** (#59). Le paquet part vers les appareils qu'il a *au moment de l'invitation* : s'il n'en a aucun, la clé du paquet n'est envoyée à personne.

### Ce qu'on construit

| Volet | Issue | Quoi |
|---|---|---|
| A | #12 | Bouton « Inviter quelqu'un » dans l'en-tête du groupe, qui passe par `client.invite`. À la création, `createRoom` sans `invite`, puis `client.invite` pour chaque personne. |
| B | #65 | **Rattrapage à l'arrivée** : quand une personne que j'ai invitée rejoint le groupe (événement `m.room.member` → `join`), mon appareil relance `shareRoomHistoryWithUser(roomId, userId)`. Elle a forcément un appareil à ce moment, puisqu'elle a dû se connecter pour cliquer sur « Rejoindre ». Son client attend encore le paquet de l'invitant et l'importe. |
| C | #59 | **Garde-fou en attendant** : dans un groupe où un membre invité n'a encore aucun appareil, un bandeau prévient l'auteur : « Marie ne s'est pas encore connectée : elle lira ce message quand vous serez tous les deux en ligne. » (texte à affiner une fois B en place). |

Points de conception du volet B :

- **Qui relance ?** Seuls les appareils de **l'invitant** : l'invité n'accepte un paquet que de lui. Si l'invitant n'est pas en ligne au moment de l'arrivée, le rattrapage se fait à sa prochaine ouverture de Causette. Il faut donc traiter les arrivées survenues hors ligne (parcourir les membres arrivés depuis la dernière fois) et retenir les rattrapages déjà faits, pour ne pas renvoyer un paquet à chaque démarrage.
- **Fenêtre de 24 heures** : matrix-js-sdk 45.2.0 accepte le paquet de l'invitant pendant **24 h après l'arrivée** (`MAX_INVITE_ACCEPTANCE_MS_FOR_KEY_BUNDLE = 24 * 60 * 60 * 1000`). Le paquet peut arriver pendant une synchro ou être réessayé au démarrage dans cette fenêtre. Au-delà, le rattrapage est inutile : le parcours initial ignore les arrivées plus anciennes.
- **Doublons** : relancer le partage alors que l'invité avait déjà reçu le paquet est sans danger (clés déjà connues).
- **Visibilité** : ne rien relancer si le groupe est en `joined` ou `invited`, comme le fait `client.invite`.

### Garanties de sécurité

- La clé du paquet n'est envoyée qu'aux appareils **signés par l'identité de chiffrement de l'invité** (stratégie `identityBasedStrategy`) ; un appareil ajouté par un tiers sans cette signature ne reçoit rien.
- L'appareil invitant doit lui-même être signé par sa propre identité (vérifié par le SDK avant tout partage). Dans Causette, tous les appareils le sont, grâce au séquestre (§5, §6).
- Le paquet déposé sur le serveur est chiffré ; le serveur ne voit qu'un fichier opaque.
- Le modèle de menace (§9) ne change pas : quelqu'un qui connaît le mot de passe de Bob lit déjà tout son historique via le séquestre. Seule la décision produit change : un **nouveau membre** lit désormais les messages antérieurs à son arrivée.

### À vérifier pendant la mise en œuvre

- ⚠️ MSC4268 n'est pas encore dans la spécification Matrix stable : surveiller les changements à chaque montée de matrix-js-sdk. Les tests de bout en bout (`web/e2e`) couvrent les deux scénarios : invitation dans un groupe existant, et membre invité avant sa première connexion. Un test surveille aussi la présence de `shareRoomHistoryWithUser`, méthode interne de `RustCrypto` utilisée faute d'exposition dans `CryptoApi`.

---

## 11. Service accueil : invitations et création des comptes

Petit service Rust (`accueil/`, axum + sqlx/Postgres, port 8091), **séparé du séquestre**. L'inscription libre est coupée en production : on entre dans l'organisation par une invitation d'un·e admin, et la page « Rejoindre » de Causette (hors périmètre de ce service) appelle les routes publiques ci-dessous.

### Rôles

- **Client admin MAS** : `client_credentials`, portée `urn:mas:admin`. Le client (`client_id` ULID, `client_secret_basic`) est déclaré dans la config de MAS (`clients` dans `.secrets/mas-secrets.yaml`, généré par `infra/setup.sh`, et `policy.data.admin_clients` dans `infra/mas/config.yaml`) ; la ressource `adminapi` est activée sur le listener web. Seul l'accueil connaît le secret (`MAS_CLIENT_SECRET_FILE`). Le jeton MAS est gardé en mémoire jusqu'à 30 s avant son expiration ; un 401 de MAS le renouvelle une fois.
- **Authentification des appels** : jeton d'accès Matrix de la personne, vérifié par `whoami` auprès de Synapse, comme le séquestre.
- **Routes d'admin** : en plus, `GET /api/admin/v1/users/by-username/{nom}` auprès de MAS doit donner `attributes.admin = true`. MAS est la seule source de vérité du statut admin (`set-admin`). Le premier admin se désigne au déploiement avec `mas-cli manage promote-admin`.

### Routes

Erreurs : JSON `{"error": "<code>"}`, codes stables en anglais, aucun texte d'interface. Dates en secondes Unix.

| Méthode et chemin | Auth | Succès | Erreurs |
|---|---|---|---|
| `POST /v1/invitations` | admin | `201 {id, token, created_at, expires_at}` : le jeton en clair n'est renvoyé que là | `401 unauthorized`, `403 forbidden` |
| `GET /v1/invitations` | admin | `200 {invitations: [{id, created_by, created_at, expires_at}]}` (en cours seulement) | `401`, `403` |
| `DELETE /v1/invitations/{id}` | admin | `204` (idempotent) | `401`, `403`, `404 invitation_not_found`, `409 invitation_used` |
| `POST /v1/invitations/verify` `{token}` | publique | `200 {valid: true, expires_at}` | `404 invitation_not_found`, `410 invitation_used`, `invitation_cancelled` ou `invitation_expired` |
| `POST /v1/invitations/redeem` `{token, username, password}` | publique | `201 {username}` | ceux de `verify`, plus `400 invalid_username`, `409 username_taken`, `400 weak_password` |
| `GET /v1/bot` | publique | `200 {user_id}` : identifiant Matrix du robot | `503 bot_unavailable` tant que le robot n'est pas en place |

| `GET /v1/members` | admin | `200 {members: [{user_id, username, display_name, admin}]}` : comptes actifs (ni verrouillés ni désactivés), sans le robot, triés par nom affiché (sinon l'identifiant) | `401`, `403` |
| `DELETE /v1/members/{username}` | admin | `204` (idempotent) | `401`, `403`, `400 invalid_username`, `404 member_not_found`, `409 cannot_remove_self`, `409 cannot_remove_bot` |

`500 internal_error` si MAS ou Synapse est injoignable ou répond de façon inattendue. Le jeton d'invitation voyage dans le corps JSON, jamais dans l'URL, pour ne pas apparaître dans les journaux d'accès.

### Invitations

- Jeton : 256 bits du générateur cryptographique du système, base64 URL. **Seul son SHA-256 est stocké** : une fuite de la base ne donne pas de lien utilisable.
- Usage unique, expiration au bout de 7 jours, annulation possible. Les invitations expirées, utilisées ou annulées donnent la même page « Ce lien n'est plus valable » côté client, mais des codes distincts côté API.
- Identifiant : minuscules, chiffres, `.`, `_`, `-`, 64 caractères au plus (vérifié avant tout appel à MAS) ; MAS peut en plus le refuser (`invalid_username`).

### Atomicité de l'utilisation

1. L'invitation est **réservée** par un `UPDATE` conditionnel (non utilisée, non annulée, non expirée, non réservée) : un seul appel concurrent la gagne, les autres reçoivent `invitation_used`. Cela se fait **avant** tout appel à MAS.
2. Création du compte dans MAS (`POST /users`) puis mot de passe (`POST /users/{id}/set-password`).
3. Succès : l'invitation est marquée utilisée. Refus de MAS (identifiant pris ou invalide, mot de passe faible) : la réservation est libérée, la personne corrige et réessaie avec la même invitation. Une réservation abandonnée par un plantage redevient prenable après 2 minutes.

**Mot de passe faible.** MAS n'a pas de « test à blanc » : `set-password` ne vient qu'après la création du compte, qui existe donc sans mot de passe (il ne peut pas se connecter). Le service note ce compte sur l'invitation sans le désactiver (un compte désactivé garderait son identifiant et la personne verrait « identifiant pris » à l'essai suivant). Au prochain essai avec le même identifiant, le compte est repris ; avec un autre identifiant accepté, l'ancien compte est désactivé ; à l'annulation de l'invitation aussi. Une invitation simplement abandonnée laisse un compte sans mot de passe, inoffensif, que l'admin peut désactiver.

### Modèle de menace

| Si… | Alors… |
|---|---|
| Quelqu'un obtient un lien d'invitation | Il peut créer **un** compte avant l'expiration (7 jours) ou l'annulation. D'où la durée courte et l'annulation. |
| Quelqu'un devine un jeton | Impossible en pratique (256 bits). Pas de limitation de débit dans le service : la mettre au reverse proxy en production. |
| La base de l'accueil fuite | Les jetons sont hachés : aucun lien utilisable. On y voit qui a invité, quand, et les identifiants créés. |
| Le jeton Matrix d'un·e admin fuite | Cette personne peut inviter ; c'est le même risque que son compte. |
| **Le service accueil est compromis** | L'attaquant détient le client admin de MAS : il peut **créer, verrouiller, désactiver des comptes, changer des mots de passe, se donner le statut admin**, donc se connecter comme n'importe qui. Il ne détient aucune clé de chiffrement, mais un mot de passe changé donne accès à la clé du coffre que le séquestre remet à ce compte (§9). C'est pourquoi le service est **séparé du séquestre** : les droits admin de MAS et les clés du séquestre ne vivent pas dans le même processus, la même base ni le même fichier de secrets. |
| L'API admin de MAS est exposée sur Internet | Elle est protégée par jeton, mais n'a pas à être publique : en production, ne laisser passer que `/oauth2/token` et le reste du site, et filtrer `/api/admin` au reverse proxy (en dev elle est sur le port 8080). |

### Départ d'un membre (issue #14)

« Retirer de l'association » (interface admin « Membres de l'association », confirmation « Cette personne ne pourra plus lire les nouveaux messages. ») appelle `DELETE /v1/members/{username}` :

1. refus si la cible est l'admin lui-même (`cannot_remove_self`) ou le robot (`cannot_remove_bot`) ; `404` si MAS ne connaît pas le compte ;
2. `POST /api/admin/v1/users/{id}/deactivate` dans MAS : sessions révoquées (l'ancien jeton répond 401, la connexion est refusée), et Synapse fait quitter ses salons au compte ;
3. l'éventuelle invitation en attente au groupe commun est oubliée ;
4. l'effacement de l'entrée au séquestre (`DELETE /v1/admin/recovery-key/@nom:serveur`, secret partagé) est **noté en base** (`effacements_sequestre_en_attente`, identifiants seulement) puis tenté tout de suite ; s'il échoue (séquestre arrêté ou mal configuré), il reste noté, est journalisé sans donnée sensible et repris toutes les 30 s avec les invitations au groupe commun. Le retrait réussit quand même : l'ordre MAS puis séquestre garantit qu'on n'efface jamais la clé d'un compte encore actif.

Idempotent : retirer un compte déjà désactivé rappelle `deactivate` (succès) et relance l'effacement, qui répond 204 si l'entrée n'existe plus. Une personne retirée ne peut pas être « réinvitée » avec le même identifiant (compte désactivé, identifiant pris).

**Nouvelles clés de groupe** : à la sortie du membre, le SDK des membres restants invalide la session Megolm du salon ; leur message suivant utilise une nouvelle session, jamais envoyée à l'ancien membre. Prouvé en e2e : `content.session_id` des événements chiffrés du groupe commun change entre le message d'avant et celui d'après le retrait. Limite : l'ancien membre garde les messages et les clés qu'il avait déjà reçus (rien n'est rétroactif).

La liste (`GET /v1/members`) lit les comptes actifs dans MAS (`GET /api/admin/v1/users?filter[status]=active`, paginé par curseur) ; les noms affichés viennent d'**un seul appel** `GET /_matrix/client/v3/rooms/{groupe commun}/joined_members` avec le jeton du robot (aucun droit en plus ; le groupe ne sert qu'aux noms, pas à savoir qui est membre). Les personnes absentes du groupe, ou tout le monde si le robot ou le groupe sont indisponibles, sont complétées par le profil individuel, lu avec le jeton de l'admin qui demande, 4 appels à la fois et 5 s d'attente au plus ; en dernier recours, l'identifiant (#97). Chaque service ne reçoit que ses propres secrets (`infra/compose.yaml`) : le service accueil voit `accueil_client_secret` et `escrow_admin_secret`, jamais la clé du séquestre (`escrow_key`) ; le séquestre voit `escrow_key` et `escrow_admin_secret`. À reproduire en production.

### Page « Rejoindre » (client web, issue #76)

Format du lien (décision #19, option B1, issue #88) : `https://<domaine-produit>/rejoindre/<domaine-de-l'organisation>#t=<jeton>`. Le jeton est dans le **fragment** : il n'est jamais envoyé au serveur, le domaine produit ne le voit donc pas dans ses journaux. Le lien est composé par `invitationLink` (`web/src/accueil/admin.ts`) :

- avec `productUrl` dans `config.json` (champ optionnel) : `<productUrl>/rejoindre/<host du client web>#t=<jeton encodé>` (le host garde son port en dev, p. ex. `localhost:8081`) ;
- sans `productUrl` : `<origine du client web>/rejoindre#t=<jeton encodé>`, lien direct vers le client web.

Le domaine produit (site statique, #89) propose l'appli ou renvoie vers `https://<domaine-de-l'organisation>/rejoindre#t=…`. Le client web ouvre `/rejoindre` (pas de routeur : `App` choisit la page d'après `location.pathname`) ; le segment `<domaine-de-l'organisation>` n'est lu que par le domaine produit et l'appli.

1. Au chargement, le jeton est lu (fragment `#t=` d'abord, puis `?t=` pour les liens envoyés avant #88, à retirer une fois leurs 7 jours de validité écoulés) puis **retiré de l'adresse** (`history.replaceState`) ; il n'est jamais affiché. Les autres paramètres du fragment sont conservés. Un fragment `#t=` n'est pas pris pour un retour de connexion (`isLoginCallback` exige `state` et `code` ou `error`), et un retour de connexion arrive sur `/`, pas sur `/rejoindre`. Le jeton est gardé dans le `sessionStorage` de l'onglet (pas de partage entre onglets, effacé à la fermeture) pour survivre à un rechargement, et effacé dès que le lien est utilisé ou reconnu inutilisable. Le nom affiché vient de la configuration.
2. `POST /v1/invitations/verify`, puis un formulaire : prénom, identifiant, mot de passe. Lien invalide, utilisé, annulé ou expiré : « Ce lien n'est plus valable… » ; mot de passe trop faible, identifiant pris ou invalide : message sur le champ concerné ; autre erreur : message générique.
3. `POST /v1/invitations/redeem`, puis la connexion habituelle (`startLogin`) avec `login_hint=mxid:@<identifiant>:<serveur>` : MAS préremplit l'identifiant (vérifié avec MAS 1.30). Le nom du serveur est le domaine de `homeserverUrl` ; s'il diffère du nom du serveur Matrix, MAS ignore l'indication et la personne saisit son identifiant.
4. L'API de création de compte de MAS ne prend pas de nom affiché : le prénom est mémorisé (`sessionStorage`) et posé par `setDisplayName` au premier démarrage du client, sans écran, uniquement si la session est bien celle du compte créé.

### Couper l'inscription libre en production

L'issue #13 réserve l'entrée à l'invitation. Dans la configuration de MAS de production (`infra/mas/config.yaml` sert de modèle pour le dev) :

```yaml
account:
  password_registration_enabled: false
```

Les comptes ne se créent plus que par le service accueil (API admin) ou `mas-cli manage register-user`. L'écran d'accueil de Causette n'expose plus de bouton « Créer un compte » : il ne propose que « Se connecter » et une phrase qui renvoie vers l'invitation. En dev, le réglage reste à `true` : les tests de bout en bout créent leurs comptes avec `mas-cli`, et le dev garde l'inscription libre. La connexion enchaînée après « Rejoindre » n'est pas touchée (c'est une connexion, pas une inscription).

### Robot Causette et groupe commun (issue #78)

À l'inscription, la personne rejoint **le groupe commun** de l'organisation, et rien d'autre. Le service agit dans Matrix au nom d'un compte robot.

**Compte et session du robot** (vérifié avec MAS 1.30) :

- Au démarrage, le service crée le compte MAS `BOT_USERNAME` (défaut `causette`) s'il n'existe pas, sans mot de passe, et lui donne le nom affiché `BOT_DISPLAY_NAME` (défaut « Causette »).
- Session : `POST /api/admin/v1/personal-sessions` avec le client admin, corps `{"actor_user_id": "<ULID MAS du robot>", "human_name": "Causette (service accueil)", "scope": "urn:matrix:client:api:* urn:matrix:client:device:CAUSETTEBOT", "expires_in": 3600}`. MAS renvoie un jeton d'accès Matrix (une seule fois), accepté par Synapse (`whoami`, `createRoom`). La session appartient au client admin (`owner_client_id`), pas à une personne.
- Le jeton expire au bout d'une heure. `POST …/personal-sessions/{id}/regenerate` (`{"expires_in": 3600}`) en rend un nouveau (MAS répond 422 si la session a été révoquée, 404 si elle a disparu : le service en crée alors une nouvelle). Le service renouvelle sur un 401 de Synapse, puis réessaie une fois. Synapse peut accepter encore quelques instants l'ancien jeton (cache d'introspection).
- **Stockage** : la base (`robot`) ne garde que l'identifiant MAS du compte et l'identifiant de la session, pas le jeton. Le jeton ne vit qu'en mémoire et n'est jamais journalisé ; au redémarrage on le régénère. Il n'y a donc aucun secret au repos à chiffrer ; la compromission de la base ne donne rien. Contrepartie : un seul exemplaire du service à la fois (un `regenerate` invalide le jeton de l'autre).

**Groupe commun** : au démarrage, si la base (`groupe_commun`) n'a pas de groupe, le robot le crée avec `COMMON_GROUP_NAME` (défaut « Toute l'association ») : `preset: private_chat`, `m.room.encryption` (`m.megolm.v1.aes-sha2`) et `m.room.history_visibility: shared` dans `initial_state`. L'identifiant du salon est gardé en base. Si le nom configuré diffère du nom enregistré, le robot envoie `m.room.name` et met la base à jour : jamais de doublon. Fenêtre connue : un plantage entre la création du salon et son enregistrement en base laisserait un salon orphelin au démarrage suivant.

**Niveaux de pouvoir** : le robot (créateur) est le seul niveau 100 ; les membres ont les droits par défaut de `private_chat` (envoyer, inviter), pas de renommage ni d'exclusion. Les admins Causette ne sont pas ajoutés : ils ne sont pas forcément membres du groupe, la liste des admins (MAS) évolue, et rien n'en dépend pour l'instant. Un futur besoin de modération passera par le robot (à faire avec #14).

**Invitation après inscription** : `redeem` réussi, le service note le nom dans `invitations_groupe_en_attente`, puis le robot invite `@<nom>:<serveur>` (`POST /rooms/{id}/invite`, « déjà dans le salon » compte comme réussi) et efface la note. **Un échec n'échoue jamais l'inscription** : il est journalisé (statut et code d'erreur, rien de sensible), la note reste, et la reprise se fait au démarrage, toutes les 30 s (tâche de fond, tant que le robot n'est pas en place ou qu'il reste des notes) et après chaque nouvelle inscription. Si MAS ou Synapse n'est pas prêt au démarrage, le service démarre quand même et réessaie.

**Côté client** : après connexion, `Chat` accepte automatiquement (`joinRoom`, sans écran) les invitations dont l'expéditeur (événement d'adhésion, signé par Synapse) est le robot, et **aucune autre**. L'identifiant du robot vient de `GET /v1/bot` plutôt que de `config.json` : une seule source de vérité (la config du service), pas de double réglage à tenir à jour. Si le service ne répond pas, aucune invitation n'est acceptée automatiquement (elle reste visible avec le bouton « Rejoindre »). Une acceptation échouée n'est pas retentée en boucle (au prochain chargement).

**Chiffrement et historique : limite connue.** Le robot n'a pas de crypto : il crée le salon et invite, mais n'envoie aucun message et ne partage aucune clé. Constaté par le test e2e `groupe-commun.spec.ts` :

- Un message écrit **après** l'arrivée d'une personne est lu par elle (les membres déjà présents partagent la clé de groupe avec le nouveau membre de façon habituelle, historique `shared`).
- Un message écrit **avant** son arrivée **n'est pas lisible** : le rattrapage d'historique (#65, `shareRoomHistoryWithUser`) n'est lancé que par l'invitant, ici le robot qui n'a pas les clés ; et la sauvegarde/le séquestre ne couvrent que les clés de la personne elle-même. Conformément au principe « lisible ou absent » (§10), ces messages ne sont pas affichés un par un : une seule ligne discrète en haut de la conversation indique « Les messages échangés avant votre arrivée dans ce groupe ne sont pas affichés. » (`web/src/ui/timeline.ts`, règle valable pour tous les groupes : message illisible et antérieur au « join » de la personne). Si les clés arrivent plus tard, le message est déchiffré et réapparaît. Piste : faire lancer le rattrapage par un membre déjà présent à l'arrivée d'un nouveau membre du groupe commun (à décider, hors de cette issue).

---

## 12. Domaine produit : site statique

Décision de l'issue #19 (appli unique, lien d'invitation B1). Le **domaine produit** (`site/`, nginx, port 8082 en dev) ne sert que des **fichiers statiques** : aucune base, aucune API, aucun compte. Son nom reste un réglage (non choisi).

| Chemin | Rôle |
|---|---|
| `/` | Page d'accueil provisoire (en attendant la page de présentation, #28) |
| `/rejoindre/<domaine>` | Page de repli, même page quel que soit le domaine : appli non installée. Affiche le domaine de l'organisation, propose « Continuer dans le navigateur » et, si configuré, « Installer l'appli » |
| `/.well-known/assetlinks.json` | Liens d'appli Android, généré au démarrage du conteneur à partir d'un modèle (`ANDROID_PACKAGE`, `ANDROID_CERT_SHA256`), servi en `application/json` |

Lien d'invitation : `https://<domaine-produit>/rejoindre/<domaine-de-l-organisation>#t=<jeton>`. La page de repli renvoie vers `<schéma>://<domaine>/rejoindre#t=<jeton>` (`https`, sauf `http` pour `localhost` et `127.0.0.1` en dev).

**Ce que le domaine produit voit, et ne voit pas**
- Il voit : l'adresse demandée, donc **le domaine de l'organisation** (chemin du lien), l'adresse IP et le navigateur du visiteur, comme tout serveur web.
- Il ne voit jamais le **jeton** : il est dans le fragment (`#t=`), que le navigateur n'envoie pas. La page lit le fragment en JavaScript, ne fait aucune requête (CSP `connect-src 'none'`, pas de `fetch`, pas d'analytique) et n'envoie pas de `Referer` (`no-referrer`).
- Il ne voit ni messages, ni comptes, ni mots de passe, ni clés.

**Redirection ouverte** : la valeur après `/rejoindre/` n'est suivie que si c'est un nom d'hôte seul (`site/host.js`) : nom de domaine valide ou `localhost`/`127.0.0.1`, port facultatif, rien d'autre (ni chemin, identifiants, schéma, espace, caractère encodé, adresse IP autre que 127.0.0.1). Sinon, message « Ce lien n'est pas valable » et aucun lien. Le jeton doit aussi être au format base64 URL. Tests : `web/src/site/host.test.ts` (validation) et `web/e2e/site-repli.spec.ts`.

**Hameçonnage** : la page affiche le domaine de l'organisation en toutes lettres, mais un lien forgé vers un domaine tiers reste possible, comme pour tout lien d'invitation ; le jeton n'est utile qu'auprès de l'organisation qui l'a émis.

**Appli Android** (issue #90) : le même lien ouvre l'appli installée (lien d'appli `autoVerify` sur `/rejoindre/*` et `/oauth/retour` du domaine produit). Elle charge `https://<domaine-de-l-organisation>/config.json` (validé), mémorise l'organisation et ouvre « Rejoindre ». La connexion à MAS utilise `client_uri` = domaine produit et revient par `https://<domaine-produit>/oauth/retour` (repli : schéma inversé du domaine produit). Détails, limites et parcours sur émulateur : [android.md](android.md). Le site n'a pas de page `/oauth/retour` : avec un lien d'appli vérifié, Android ouvre l'appli sans charger la page.

## 13. Thèmes de marque (issue #104)

Un client web peut s'afficher aux couleurs d'une organisation **uniquement par son `config.json`** (`organization` et `theme`), sans build propre. Le thème s'applique au web et à l'appli Android (qui lit le `config.json` de l'organisation désignée par l'invitation ; un `logoUrl` en chemin, comme `/themes/tilia/logo.svg`, y est résolu sur le domaine de l'organisation).

| Réglage | Rôle |
|---|---|
| `organization.name`, `organization.logoUrl`, `organization.logoDarkUrl` | Nom, logo et sa variante facultative pour le mode sombre (chemin servi par le domaine du client, ou adresse `https://`). Un logo absent ou en erreur est simplement masqué : le nom reste affiché. |
| `theme.light`, `theme.dark` | Couleurs par mode : `bg` (fond), `panel` (surface : barre latérale, en-têtes, dialogues), `text`, `muted` (texte secondaire), `accent`, `accentContrast` (texte sur l'accent). Toutes facultatives. |
| `theme.accent`, `theme.accentContrast` | Ancien format, toujours valide : valent pour les deux modes (`light` et `dark` les remplacent). |
| `theme.font` | Pile de polices **système** : `system` (défaut), `humanist`, `geometric`, `serif`. Aucune police n'est chargée (la CSP `font-src 'self'` l'interdit pour un service tiers). Une police propre à une marque demanderait un fichier servi par le domaine du client : non fait, à décider. |

Couleurs : `#rgb`, `#rrggbb` ou `rgb(r, g, b)` (entiers 0 à 255), et rien d'autre (`parseColor`, `web/src/ui/theme.ts`).

**Sécurité** : le thème est écrit dans une feuille `<style id="causette-theme">` construite **uniquement** à partir de couleurs revalidées et normalisées en `#rrggbb` et de piles de polices fixes ; aucun texte de la config n'entre dans le CSS (pas d'injection, pas de `url()`). La CSP autorise déjà `style-src 'unsafe-inline'`, aucun assouplissement.

**Contraste (WCAG AA, 4,5:1)** : `parseConfig` écarte une couleur de format invalide (valeur par défaut conservée, avertissement dans la console). `applyTheme` contrôle ensuite chaque mode séparément, sur la palette complète (config par-dessus les valeurs par défaut de `index.css`) : texte sur fond, sur surface, sur bulle et sur bulle propre (20 % d'accent sur le fond), texte secondaire sur fond et sur surface, texte sur accent. Si un contrôle échoue, **tout le mode** garde ses couleurs par défaut, avec un avertissement dans la console. L'appli démarre dans tous les cas. L'accent n'est jamais utilisé comme couleur de texte (`styles.test.ts`) : une couleur de marque trop claire pour le texte reste valable en accent ou en fond.

Dès que `bg`, `panel` ou `text` change, les bulles et les bordures sont dérivées du texte et du fond (`color-mix`). Prévisualisation, exemples et logos : [infra/web/themes/README.md](../infra/web/themes/README.md).

![Les Tilleuls, mode clair](themes-les-tilleuls-clair.png)
![Tilia, mode sombre](themes-tilia-sombre.png)
