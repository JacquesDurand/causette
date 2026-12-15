# Thèmes de marque (dev)

Deux exemples de `config.json` complets, pour montrer Causette aux couleurs des deux marques (issue #104).
La liste des réglages et les règles de contraste sont dans [docs/architecture.md](../../../docs/architecture.md#13-thèmes-de-marque-issue-104).

| Fichier | Marque | Client de dev |
|---|---|---|
| `les-tilleuls.json` | Les Tilleuls | http://localhost:8084 (`web-tilleuls`) |
| `tilia.json` | Tilia | http://localhost:8083 (`web-tilia`) |

Le client habituel (`web`, http://localhost:8081, `infra/web/config.json`) reste inchangé : c'est celui de la CI.

## Prévisualiser

```bash
cd infra
docker compose --profile brands up -d --build web-tilia web-tilleuls
```

Les deux clients utilisent la même image et la même stack (Synapse, MAS, séquestre, accueil) ; seule leur
`config.json` change. Leurs origines sont déjà autorisées (`ALLOWED_ORIGINS` du séquestre et de l'accueil : si
vous venez de modifier `compose.yaml`, recréez-les avec `docker compose up -d escrow accueil`).
Une invitation créée depuis http://localhost:8083 donne `http://localhost:8082/rejoindre/localhost:8083#t=…`, qui
mène à la page « Rejoindre » de ce client, avec sa marque. Mode clair ou sombre : celui du système (ou
l'émulation `prefers-color-scheme` des outils de développement du navigateur).

Parcours automatisé avec captures (stack et clients lancés) :

```bash
cd web
E2E_BRANDS=1 E2E_SHOTS_DIR=/tmp/marques CHROMIUM_PATH=/usr/bin/chromium pnpm test:e2e e2e/marques.spec.ts
```

Pour essayer un thème sans conteneur : modifier `theme` dans `infra/web/config.json` (client :8081), puis
`docker compose restart web` (sans commiter le changement).
Une couleur invalide ou illisible est ignorée et signalée dans la console du navigateur.

## Logos

Ils sont servis sans reconstruire l'image (`infra/web/themes/<marque>/` est monté dans le client).

- **Les Tilleuls** : `les-tilleuls/logo.svg` (fourni par le mainteneur) et `les-tilleuls/logo-dark.svg`, la même image
  avec le texte en clair pour le mode sombre (`organization.logoDarkUrl`).
- **Tilia** : volontairement **sans logo**, pour montrer le comportement par défaut : le nom de l'organisation s'affiche seul.

Sans fichier (ou en cas d'erreur), le logo est masqué et le nom reste affiché. Format conseillé : SVG ou PNG à fond
transparent, hauteur d'affichage 2,5 rem (4 rem sur l'accueil) ; un logo très large est réduit à la largeur disponible.
Si le logo n'est pas lisible sur fond sombre, fournissez une variante dans `logoDarkUrl`.

## Couleurs

- **Les Tilleuls** : relevées dans les feuilles de style de https://les-tilleuls.coop/ (accent `#df3011`, texte `#131a25`
  et `#414956`, fond `#f0eded`, bleu nuit `#131a25` pour le mode sombre). Les surfaces et textes secondaires du mode
  sombre (`#1c2533`, `#b5bbc4`) sont dérivés.
- **Tilia** : relevées sur une capture d'écran de https://tilia.coop/ (fond crème `#f7f4ec`, bleu nuit `#121629`,
  vert `#22a055`, vert clair sur fond sombre `#55d388`, textes secondaires `#57534e` et `#a8a29e`). Le texte blanc sur le
  vert n'atteint pas 4,5:1 (3,4:1) : les boutons verts portent un texte bleu nuit (5,3:1), comme le reste de la marque.
  La surface sombre `#1c2139` est dérivée.

Polices : les sites de marque utilisent des polices propres (Neulis, Ubuntu pour les Tilleuls) ; l'exemple s'en tient à
la pile système `humanist` (qui place Ubuntu en premier si elle est installée). Fournir la police de marque
supposerait de la servir depuis le domaine du client (`font-src 'self'`) : à décider plus tard.
