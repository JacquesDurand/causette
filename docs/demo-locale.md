# Démo locale guidée (PC + téléphone Android)

Ce tuto se suit « à l'aveugle » : une action par étape, et ce qu'on doit voir ensuite. Il a été déroulé
de bout en bout sur l'émulateur Android (Android 16) et Chrome, sur une base vierge.

Ce qu'on montre : un·e admin invite quelqu'un dans l'association, la personne arrive sur son téléphone,
les deux s'écrivent en discussion chiffrée, puis la personne se connecte aussi sur un autre navigateur
et retrouve ses messages. Enfin l'admin la retire de l'association.

## Matériel

- Un PC avec Docker, et ce dépôt.
- Un navigateur pour l'admin, un second navigateur (ou une fenêtre de navigation privée) pour le « second appareil ».
- Un téléphone Android branché en USB (ou l'émulateur).

## À annoncer pendant la démo

- **Pas de notifications** pour l'instant : il faut ouvrir l'appli pour voir les nouveaux messages (#21).
- **Pas de connexion par QR code** sur un nouvel appareil pour l'instant (#11) : on se connecte avec
  son identifiant et son mot de passe.
- C'est une démo locale : tout tourne sur le PC, rien n'est accessible depuis Internet.

## 1. Préparation (avant l'arrivée des collègues)

### 1.1 Le téléphone

1. Sur le téléphone, ouvrez **Paramètres**, puis **À propos du téléphone**.
2. Touchez sept fois **Numéro de build**. Le téléphone dit « Vous êtes maintenant développeur ».
3. Revenez dans **Paramètres**, puis **Système**, puis **Options pour les développeurs**.
4. Activez **Débogage USB**.
5. Branchez le téléphone au PC avec un câble USB.
6. Sur le téléphone, une fenêtre demande « Autoriser le débogage USB ? ». Cochez « Toujours autoriser » et touchez **Autoriser**.

Les noms des menus changent un peu selon la marque du téléphone. Avec le débogage Wi-Fi, c'est
équivalent : le script ne voit que ce que `adb devices` affiche.

### 1.2 Le script

1. Ouvrez un terminal dans le dossier du dépôt.
2. Tapez :

   ```bash
   scripts/demo-locale.sh
   ```

   Pour repartir de zéro (efface tous les comptes et messages locaux, demande confirmation) :
   `scripts/demo-locale.sh --reset`. Pour la démo aux couleurs de Tilia et des Tilleuls :
   `scripts/demo-locale.sh --marques` (voir plus bas). Sans téléphone : `--sans-telephone`.
   Toutes les options : `scripts/demo-locale.sh --help`.
3. Attendez la fin. La première fois, comptez quelques minutes (construction de l'appli Android).
   Le script affiche « Prêt ! », les adresses, l'identifiant et le **mot de passe de l'admin**.
4. **Notez le mot de passe maintenant** : il n'est affiché qu'une fois. Il reste dans
   `infra/.demo/admin-password` (lisible par vous seul, ignoré par git) : `cat infra/.demo/admin-password`.
5. Sur le téléphone, une appli **Causette** est installée. Vous n'avez pas besoin de l'ouvrir.

Le script peut être relancé sans risque : il ne recrée ni le compte admin ni les données.
Si le projet Docker de la stack n'est pas `causette`, lancez-le avec `COMPOSE_PROJECT_NAME=<nom>` devant.

## 2. L'admin, sur le PC

L'admin de démo s'appelle `admin-demo`, avec le mot de passe de l'étape 1.2.

### 2.1 Connexion

1. Sur le PC, ouvrez http://localhost:8081.
   - Vous voyez « Association de démonstration » et un bouton **Se connecter**.
2. Cliquez sur **Se connecter**.
   - Une page « Se connecter » s'affiche (en anglais, « Sign in », selon la langue du navigateur).
3. Dans **Nom d’utilisateur** (« Username »), tapez `admin-demo`.
4. Dans **Mot de passe** (« Password »), tapez le mot de passe de l'admin, puis cliquez sur **Continuer** (« Continue »).
   - Vous voyez « C’est bien vous ? » avec « Admin de démo ».
   - Ignorez le lien « Créer un compte » : on n'entre dans l'association que par invitation.
5. Cliquez sur **Oui, c’est moi**.
   - L'écran de discussion s'ouvre. À gauche : **+ Nouveau groupe**, **Inviter dans l’association**,
     **Membres de l’association**, et le groupe **Toute l'association**.

### 2.2 Découverte

1. Cliquez sur **Toute l'association**.
   - La conversation s'ouvre, avec un cadenas : elle est chiffrée.
   - Un bandeau peut dire que « Causette » ne s'est pas encore connecté : c'est normal, Causette est le robot de l'association.
2. Cliquez sur **Membres de l’association**.
   - La liste ne montre que « Admin de démo (administrateur) (vous) ».
3. Cliquez sur **Fermer**.

### 2.3 Créer une invitation

1. Cliquez sur **Inviter dans l’association**.
2. Cliquez sur **Créer un lien d’invitation**.
   - Un lien apparaît dans « Lien d’invitation », avec un QR code et la date de validité (une semaine).
   - Le message jaune dit : « Copiez le lien maintenant : il ne pourra plus être affiché. »
3. Cliquez sur **Copier le lien**.
   - Le message « Lien copié. » apparaît.
4. Laissez la fenêtre ouverte, et passez à la partie 3.

![Fenêtre « Inviter quelqu’un dans l’association » avec le lien et son QR code](demo-locale-admin-invitation.png)

## 3. Le membre, sur le téléphone

Le lien d'invitation est copié sur le PC. Un script l'envoie au téléphone.

1. Dans le terminal, tapez `scripts/demo-locale.sh lien '` (avec l'apostrophe, sans appuyer sur Entrée).
2. Collez le lien copié (Ctrl+Maj+V dans la plupart des terminaux), puis tapez une apostrophe `'` et appuyez sur Entrée.
   - Le terminal répond « Lien ouvert sur le téléphone ».
   - Sur le téléphone, l'appli Causette s'ouvre sur « Bienvenue chez Association de démonstration »,
     avec « Organisation : Association de démonstration (localhost:8081) ».
3. Touchez **Votre prénom** et tapez `Claire`.
4. Touchez **Votre identifiant** et tapez `claire`.
5. Touchez **Votre mot de passe** et tapez `Mdp-demo-claire-2026`.
6. Touchez **Créer mon compte**.
   - « Votre compte est créé. Connexion en cours… » puis une page de connexion s'ouvre.
   - Si Chrome propose de se connecter à Google (« Make Chrome your own »), touchez « Use without an account ».
7. Sur cette page, l'identifiant `claire` est déjà rempli. Touchez **Password** (ou **Mot de passe**), tapez `Mdp-demo-claire-2026`,
   puis touchez **Continue** (ou **Continuer**).
   - Si Chrome propose d'enregistrer le mot de passe ou de traduire la page, ignorez-le.
8. Vous voyez « C’est bien vous ? » avec « claire ». Touchez **Oui, c’est moi**.
   - Vous arrivez dans l'appli : « Claire » en haut, **Se déconnecter**, **+ Nouveau groupe**, et le groupe **Toute l'association**.
9. Touchez **Toute l'association**.
   - La conversation s'ouvre sous la liste, avec un cadenas.
10. Touchez **Écrire un message…**, tapez `Bonjour de la part de Claire`, puis touchez **Envoyer**.
    - Le message apparaît.
11. Sur le PC, cliquez sur **Fermer** puis sur **Toute l'association** (au besoin, rechargez la page avec F5).
    - Vous voyez le message de Claire.
12. Sur le PC, écrivez `Bienvenue Claire !` dans **Écrire un message…** et cliquez sur **Envoyer**.
    - Sur le téléphone, le message de « Admin de démo » apparaît en quelques secondes.

![Écran « Rejoindre » sur le téléphone](demo-locale-telephone-rejoindre.png)

Rien ne s'est affiché qui parle de clés ou de sécurité : le chiffrement est invisible.
Claire ne voit pas les messages envoyés avant son arrivée dans un groupe : c'est normal pour le groupe commun.

## 4. Un groupe, créé par l'admin

1. Sur le PC, cliquez sur **+ Nouveau groupe**.
2. Dans **Nom du groupe**, tapez `Réunion du bureau`.
3. Dans **Inviter quelqu’un (facultatif)**, tapez `@claire:localhost`.
4. Cliquez sur **Créer**.
   - Le groupe **Réunion du bureau** apparaît et s'ouvre.
5. Écrivez `Voici le groupe du bureau.` et cliquez sur **Envoyer**.
6. Sur le téléphone, dans la liste, **Réunion du bureau** porte l'étiquette « Invitation ». Touchez-le.
   - « Vous êtes invité·e à rejoindre « Réunion du bureau ». »
7. Touchez **Rejoindre**.
   - Le message « Voici le groupe du bureau. » s'affiche : Claire lit même ce qui a été écrit avant d'entrer.
8. Sur le téléphone, écrivez `Merci, c'est bien reçu` et touchez **Envoyer**.
   - Sur le PC, le message de Claire apparaît.

![Le groupe sur le téléphone : la liste en haut, la conversation en dessous](demo-locale-telephone-groupe.png)

## 5. Un second appareil

Claire se connecte aussi depuis un autre navigateur. **Laissez passer une minute** après son dernier message
sur le téléphone avant de commencer.

Aucune clé ni code à saisir : l'identifiant et le mot de passe suffisent. La clé de récupération de
Claire est gardée automatiquement par le serveur de l'association, et c'est elle qui rend l'historique lisible.

1. Ouvrez un autre navigateur (ou une fenêtre de navigation privée) sur http://localhost:8081.
   - Vous voyez « Association de démonstration » et **Se connecter**.
2. Cliquez sur **Se connecter**, puis dans **Nom d’utilisateur** tapez `claire` et dans **Mot de passe** `Mdp-demo-claire-2026`.
   Cliquez sur **Continuer**.
3. Cliquez sur **Oui, c’est moi**.
   - L'appli s'ouvre directement, sans aucun écran de clé.
4. Cliquez sur **Réunion du bureau**.
   - Vous lisez « Voici le groupe du bureau. » et « Merci, c'est bien reçu ».
5. Cliquez sur **Toute l'association**.
   - Vous lisez les messages échangés depuis l'arrivée de Claire.

Si vous voyez « Ce message n’est pas encore lisible sur cet appareil. » : attendez une minute, puis rechargez la page (F5).

## 6. Le départ

1. Sur le PC de l'admin, cliquez sur **Membres de l’association**.
   - La liste montre « Admin de démo (administrateur) (vous) » et « Claire », avec **Retirer de l’association**.
2. Sur la ligne de Claire, cliquez sur **Retirer de l’association**.
   - « Cette personne ne pourra plus lire les nouveaux messages. » avec **Oui, retirer** et **Non, garder**.
3. Cliquez sur **Oui, retirer**.
   - « Claire a été retiré·e de l’association. » ; elle disparaît de la liste.
4. Regardez le téléphone et le second navigateur.
   - Au bout de quelques secondes, on voit « Déconnexion… » puis l'écran d'accueil avec
     « Votre session a expiré, merci de vous reconnecter. »
5. Sur le téléphone, touchez **Se connecter**.
   - Une page indique « Compte supprimé » (« Account deleted » en anglais) : Claire ne peut plus entrer.

## 7. Remise à zéro après la démo

1. Dans le terminal, tapez `scripts/demo-locale.sh --reset`.
2. Le script prévient que tout sera effacé. Tapez `oui`, puis appuyez sur Entrée.
   - Il efface les comptes et les messages, redémarre la stack, recrée l'admin, et réinstalle l'appli
     (vidée) sur le téléphone. Un **nouveau mot de passe admin** s'affiche : notez-le.

Pour arrêter la stack sans rien effacer : `docker compose -p causette down` (dans `infra/`).

## Démo aux couleurs de Tilia ou des Tilleuls

1. Lancez `scripts/demo-locale.sh --marques`.
2. Utilisez, à la place de http://localhost:8081 :
   - http://localhost:8083 pour Tilia ;
   - http://localhost:8084 pour les Tilleuls.
3. Le reste ne change pas. Le lien d'invitation mène à « Bienvenue chez Tilia » (ou « …les Tilleuls ») sur le téléphone.

L'appli du téléphone retient une seule organisation. Pour changer de marque, déconnectez-vous
avant (**Se déconnecter**) ou faites une remise à zéro (partie 7).

## Si ça coince

**Le téléphone n'est pas détecté** (« Aucun téléphone détecté »).
- Rebranchez le câble, essayez un autre câble ou un autre port (certains câbles ne font que charger).
- Déverrouillez le téléphone et acceptez « Autoriser le débogage USB ».
- Tapez `adb devices` : le téléphone doit apparaître avec « device » (pas « unauthorized »).
- Plusieurs téléphones branchés : `ANDROID_SERIAL=<numéro> scripts/demo-locale.sh`.
- Puis relancez `scripts/demo-locale.sh`.

**Le téléphone ne trouve plus la stack** (message « Une erreur est survenue. Vous pouvez réessayer. »)
après un débranchement ou un redémarrage du téléphone : les liaisons `adb reverse` sont perdues.
Relancez `scripts/demo-locale.sh` (ou la commande `lien`, qui les refait).

**La page de connexion du téléphone propose un autre compte** (« C’est bien vous ? » avec le nom de quelqu'un d'autre) :
Chrome a gardé une session de la démo précédente. Touchez **Non, ce n’est pas moi**, puis connectez-vous avec le bon compte.

**« could not find client »** sur la page de connexion du téléphone : l'appli garde les traces d'une ancienne
base. Relancez `scripts/demo-locale.sh --reset`, ou, sur le téléphone, videz les données de l'appli Causette.

**« Ce lien n’est plus valable »** : un lien ne sert qu'une fois. Créez-en un autre (partie 2.3).

**Le script dit que la stack n'a pas démarré** : un autre projet Docker occupe peut-être les mêmes ports
(`docker ps`). Arrêtez-le, puis relancez.

**Mot de passe de l'admin perdu** : `cat infra/.demo/admin-password`.

**Le script dit « L'installation a échoué »** : désinstallez l'appli Causette du téléphone, puis relancez le script.
