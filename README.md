# ⬡ Game Support Tracker — version web (PWA)

Surveille la liste communautaire des APWorlds Archipelago et affiche **ce qui a changé depuis ta dernière vérification** : jeux ajoutés / retirés, changements de statut, nouvelles releases GitHub.

Refonte web de l'application de bureau : rien à installer, pas d'exécutable, ça marche sur PC, Mac, Linux, Android et iPhone, et ça s'installe comme une app (PWA) depuis le navigateur.

https://enzobagnis.github.io/GameSupportTracker/

---

## Architecture

```
 ┌────────────────────── GitHub (gratuit) ───────────────────────┐
 │                                                                │
 │  GitHub Action (toutes les 2 h)                                │
 │   scripts/fetch-data.mjs                                       │
 │     • Google Sheet (htmlview → liens conservés, CSV en secours)│
 │     • Wiki PopTracker                                          │
 │     • Releases GitHub (GraphQL, ~15 requêtes, token de l'Action)│
 │        │                                                       │
 │        ▼                                                       │
 │   site/data/latest.json   ← dernier état complet               │
 │   site/data/history.json  ← journal des changements (180 j)    │
 │        │  commit + déploiement GitHub Pages                    │
 └────────┼───────────────────────────────────────────────────────┘
          ▼
 ┌──────────── Navigateur / app installée ────────────┐
 │  Service worker : app hors-ligne                    │
 │  IndexedDB      : TA référence + ton historique     │
 │                   + tes jeux possédés               │
 │  diff(référence, latest.json) → « nouveautés »      │
 └─────────────────────────────────────────────────────┘
```

Pas de serveur à maintenir ni de base de données : un site statique et une Action planifiée.

Bonus par rapport à l'exe :
- **Plus besoin de token GitHub** pour les utilisateurs : les releases sont récupérées une fois pour tout le monde par l'Action.
- **Pas de problème CORS** : le navigateur ne lit que des fichiers servis par le même site.
- Les colonnes sont repérées par leur **nom d'en-tête**, donc l'appli ne casse pas si les mainteneurs du Sheet réordonnent les colonnes.

---

## Le problème du cache (et comment il est résolu)

Avec l'exe, `archipelago_cache.json` sert de **référence** : au check suivant, on compare et on voit exactement ce qui est nouveau. Dans un navigateur, compter sur le *cache HTTP* serait une mauvaise idée : il est vidé n'importe quand, il n'est pas lisible proprement, et « vider le cache » ferait tout perdre.

La solution repose sur trois couches complémentaires, sans base de données :

### 1. La référence est stockée dans IndexedDB (pas dans le cache)
`site/js/db.js` stocke **le snapshot complet** que tu as « vu » en dernier (≈ 500 Ko), exactement comme l'exe.
- IndexedDB n'est **pas** vidé par un rafraîchissement ou par « vider le cache des images et fichiers ».
- L'app appelle `navigator.storage.persist()` : quand c'est accordé (automatique si l'app est installée ou le site en favori sur Chrome/Edge, sur demande sous Firefox), le navigateur **ne supprime jamais** ces données de lui-même.
- ⚠ **iPhone / Safari** : un site non installé perd ses données après 7 jours sans visite. Une fois **ajoutée à l'écran d'accueil**, l'app n'est plus concernée. L'appli l'explique à l'utilisateur dans les paramètres.

Le fonctionnement est le même que l'exe : au premier lancement, la liste actuelle devient la référence. Ensuite, « Vérifier » compare la référence au `latest.json` du serveur, affiche les changements, puis la référence est mise à jour. Le bouton affiche en plus un **badge** avec le nombre de nouveautés en attente dès l'ouverture.

### 2. Un historique côté serveur, sans base de données
À chaque exécution, l'Action compare l'ancien et le nouvel état et ajoute les changements dans `site/data/history.json` (un simple fichier JSON versionné dans le repo).
→ Onglet **« Par période »** : *« qu'est-ce qui a changé ces 7 derniers jours / depuis le 12 novembre ? »*. Ça marche **sur n'importe quel appareil, même sans aucune donnée locale** (nouveau téléphone, navigation privée, données effacées). Les changements sont *composés* : un jeu ajouté puis retiré dans la période n'apparaît pas, et Stable → Unstable → Stable non plus.

### 3. Sauvegarde / transfert manuel
Paramètres → *Exporter une sauvegarde* produit un `.json` (référence, historique, jeux possédés) à réimporter sur un autre appareil.
L'import accepte aussi **le `archipelago_cache.json` de l'exe** (`%APPDATA%\GameSupportTracker\`) : les utilisateurs actuels gardent leur référence et leurs jeux Steam/Playnite.

---

## Déploiement (GitHub Pages)

1. Pousser ce dossier sur le repo (branche `main`).
2. **Settings → Pages → Source : GitHub Actions**.
3. **Settings → Actions → General → Workflow permissions : Read and write**.
4. Onglet **Actions → Update data & deploy → Run workflow** pour le premier déploiement.

Le site est ensuite disponible sur `https://<utilisateur>.github.io/<repo>/` et les données se mettent à jour toutes les 2 heures.

> GitHub désactive les workflows planifiés d'un repo public après 60 jours sans activité. Les commits de données de l'Action comptent normalement comme activité, mais si les données ne changent pas pendant longtemps, il suffit de relancer le workflow à la main.

## Développement local

Node 20+ seulement, **aucune dépendance**, aucune étape de build.

```bash
npm run data      # récupère les données → site/data/ (GITHUB_TOKEN=... pour les releases)
npm run serve     # http://localhost:8080
npm test          # tests (diff, parsing du Sheet, matching, Playnite)
npm run aliases   # aliases.xlsx → site/data/aliases.json
```

Le service worker est **désactivé sur localhost** pour ne pas servir de vieux fichiers pendant le dev. Ajoute `?sw` à l'URL pour le tester.

## Structure

| Fichier | Rôle |
|---|---|
| `site/index.html`, `site/css/app.css` | Interface (cartes sur mobile, tableau sur desktop, thème clair/sombre auto) |
| `site/js/app.js` | État, rendu, vérification, paramètres, import/export |
| `site/js/diff.js` | Diff de snapshots + composition (**partagé** navigateur / Action) |
| `site/js/matching.js` | PopTracker, extraction des repos GitHub, jeux possédés (port de `data.py`) |
| `site/js/db.js` | Stockage IndexedDB + stockage persistant |
| `site/js/playnite.js` | Lecture du `.zip` Playnite **dans le navigateur** (rien n'est envoyé) |
| `site/js/config.js` | Onglets du Sheet, URL PopTracker, proxy Steam |
| `site/sw.js`, `site/manifest.webmanifest` | PWA : hors-ligne + installation |
| `site/lang/*.json` | Traductions (en, fr, sv). Une clé manquante retombe sur l'anglais |
| `scripts/fetch-data.mjs` | Script de l'Action |
| `worker/steam-proxy.js` | Proxy Steam optionnel (Cloudflare Worker) |

## Jeux possédés

- **Manuel** : bouton « Modifier les jeux possédés » ou case dans la fiche d'un jeu.
- **Playnite** : import du `.zip` de sauvegarde (Steam, GOG, Epic, itch… d'un coup), lu localement.
- **Steam** (optionnel) : l'API Steam n'autorise pas les appels depuis un navigateur et la clé doit rester secrète. `worker/steam-proxy.js` est un Cloudflare Worker gratuit qui garde **une** clé API côté serveur ; les utilisateurs n'entrent que leur SteamID (ou pseudo de profil). Déploiement :
  ```bash
  cd worker && npx wrangler login && npx wrangler secret put STEAM_API_KEY && npx wrangler deploy
  ```
  Puis renseigner l'URL du worker dans `STEAM_PROXY_URL` (`site/js/config.js`). Tant que c'est vide, la section Steam est masquée.

## Ajouter un onglet du Sheet

Ajouter une entrée dans `TABS` (`site/js/config.js`) avec son `gid` (visible dans l'URL du Sheet). Un nouvel onglet n'inonde pas les nouveautés : il est simplement intégré à la référence au check suivant.

## Source des données

[Google Sheet communautaire Archipelago](https://docs.google.com/spreadsheets/d/1iuzDTOAvdoNe8Ne8i461qGNucg5OuEoF-Ikqs8aUQZw) et [wiki Archipelago](https://archipelago.miraheze.org/) pour PopTracker.

Licence MIT.
