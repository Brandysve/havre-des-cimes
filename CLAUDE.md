# Le Havre des Cimes — Galerie de la chasse aux screenshots

Mini site pour l'évènement du premier mois de la guilde **Le Havre des Cimes** (WoW Forever) :
une **page publique** (cagnotte + galerie de screenshots + indices) et un **espace admin** caché sur `/admin/`.
Tout se met à jour **en temps réel** côté joueurs, sans recharger la page.

Principe clé : **une seule image envoyée par screenshot**. L'admin la **recadre** (zoom + déplacement) pour créer
la vignette et les indices. Chaque cadrage a un **cadrage de départ** mémorisé, que la réinitialisation restaure.

## Stack technique (et pourquoi)

| Besoin | Choix | Raison |
|---|---|---|
| Front | HTML + CSS + JavaScript **vanilla** (modules ES) | Aucun build, aucune dépendance à installer. On édite, on pousse, c'est en ligne. |
| Base de données, temps réel, stockage d'images, connexion admin | **Supabase** (offre gratuite) | Gratuit, **sans carte bancaire**, inscription possible via GitHub. Fournit Postgres + Realtime + Storage + Auth dans un seul service. |
| SDK | `@supabase/supabase-js@2` chargé depuis jsDelivr (CDN) | Pas de `npm install`. |
| Hébergement | **GitHub Pages** (recommandé) ou Netlify / Cloudflare Pages | Gratuit, sans carte bancaire, site statique. |
| Polices | Google Fonts : Cinzel Decorative, Cinzel, Crimson Text | Proches du style des titres de WoW (la police officielle Friz Quadrata n'est pas libre). |
| Icônes pièces | Icônes WoW `assets/money-gold.gif` / `assets/money-silver.gif` (13×13, affichées en `pixelated`) | Voir `COIN_ICONS` dans `js/config.js`. |

Limites de l'offre gratuite Supabase à garder en tête : 500 Mo de base, 1 Go de stockage, et le projet
se met **en pause après ~1 semaine sans activité** (on le réveille en un clic depuis le dashboard).
Ouvre le site/dashboard la veille de l'évènement pour être sûr qu'il est actif.

> Pourquoi pas Firebase ? Firebase Storage exige désormais le plan payant (Blaze, carte bancaire) pour les nouveaux projets.

## Arborescence

```
havre-des-cimes/
├── index.html          # Page publique (cagnotte + galerie + visionneuse)
├── admin/
│   └── index.html      # Espace admin → URL /admin/ (aucun lien depuis la page publique)
├── assets/
│   └── money-gold.gif, money-silver.gif   # Icônes de pièces WoW
├── css/
│   └── style.css       # Thème WoW partagé public + admin
├── js/
│   ├── config.js       # ⚙️ URL + clé Supabase, constantes (cagnotte, coût indice, icônes)
│   ├── supabase.js     # Client Supabase + helpers partagés (fetch, temps réel, affichage monnaie)
│   ├── crop.js         # Géométrie du cadrage (zoom/centre) + rendu canvas des images recadrées
│   ├── app.js          # Logique de la page publique
│   └── admin.js        # Logique admin (auth, cagnotte, screenshots, outil de cadrage, réinitialisation)
├── supabase/
│   └── schema.sql      # Tables, RLS, fonctions, realtime, bucket — à exécuter une fois
└── CLAUDE.md
```

Tous les chemins sont **relatifs** (`css/…`, `../js/…`) pour fonctionner aussi bien à la racine d'un domaine
que dans un sous-dossier GitHub Pages (`pseudo.github.io/havre-des-cimes/`).

## Modèle de données

- **`settings`** : une seule ligne (`id = 1`), `pot_pa` = cagnotte en **PA** (1 PO = 100 PA, départ 1000 = 10 PO).
  Jamais négative (contrainte + `greatest(0, …)`).
- **`screens`** : une énigme. `position` (ordre 0..n), `solved` (résolu → vignette grisée + V doré),
  `source_path` = image originale dans le bucket **privé** `sources`.
- **`screen_views`** : les cadrages d'un screen. `position 0` = **vignette** (toujours visible),
  `position ≥ 1` = **indices** (`visible` = montré aux joueurs ou non, caché par défaut).
  - Cadrage **actuel** : `zoom`, `cx`, `cy`, `image_path` → ce que voient les joueurs.
  - Cadrage **de départ** : `start_zoom`, `start_cx`, `start_cy`, `start_image_path` → référence mémorisée.
  - `image_path` / `start_image_path` = images 1920×1080 **déjà recadrées** dans le bucket public `screens`.
    Les deux sont identiques tant que le cadrage n'a pas été modifié depuis le départ.
- Fonctions RPC (admin uniquement) : `adjust_pot(delta)`, `set_pot(value)`, `reset_event()`.

### Le cadrage (`js/crop.js`)

Un cadrage = `{ zoom, cx, cy }` :
- `zoom = 1` : l'image remplit exactement le cadre 16:9 (comme `object-fit: cover`) ; `zoom = 4` : 4× plus près ; max `MAX_ZOOM` (30).
- `cx, cy` (0..1) : point de l'image placé au centre du cadre. `viewGeometry()` les borne pour que l'image couvre toujours le cadre.
- L'admin génère l'image recadrée dans son navigateur (`renderViewBlob()`, canvas 1920×1080, WebP) puis l'envoie dans `screens`.
  **Les joueurs ne reçoivent jamais l'image originale** : impossible de « tricher » en ouvrant l'image dans un nouvel onglet.

### Actions sur un cadrage (outil de cadrage de l'admin)

| Bouton | Effet |
|---|---|
| **Appliquer ce cadrage** | Remplace le cadrage **actuel** (visible tout de suite si la vue est affichée). Le départ est conservé. |
| **Définir comme cadrage de départ** | Enregistre ce cadrage comme **départ** ET comme cadrage actuel. |
| **Recharger le cadrage de départ** | Remet le départ dans l'outil (rien n'est enregistré avant « Appliquer »). |
| **Revenir au cadrage de départ** (dans la liste) | Restaure directement le départ, sans regénérer d'image. |
| **+ Nouvel indice** | Crée une nouvelle vue (cachée) à partir d'un cadrage de la même image. |
| **Tout réinitialiser** | `reset_event()` : plus aucun « résolu », indices cachés sauf vignettes, tous les cadrages remis au départ (+ option cagnotte à 10 PO). |

Commandes de l'outil : molette = zoom vers le curseur, glisser = déplacer, flèches du clavier (Maj = plus vite), `+`/`-`,
pavé de flèches, curseur de zoom, et **clic sur la mini-carte** pour centrer le cadrage à un endroit précis.

## Sécurité

- La clé anon/publishable dans `js/config.js` est **publique par nature**. La sécurité vient de la **RLS** :
  - public (`anon`) : lecture de `settings`, `screens`, et **uniquement** des `screen_views` où `visible = true`
    → les indices cachés ne sont jamais envoyés au navigateur des joueurs ;
  - connecté (`authenticated`) : lecture/écriture totale.
- Il n'y a **qu'un seul compte admin**, créé à la main. **Les inscriptions publiques doivent être désactivées**,
  sinon n'importe qui pourrait créer un compte et devenir admin.
- Bucket `screens` **public** en lecture (images recadrées), écriture réservée aux connectés. Noms de fichiers en UUID, listing fermé.
- Bucket `sources` **privé** : les originaux ne sont lisibles que par l'admin connecté (téléchargés via `download()`).
- La page publique crée un client Supabase **sans session** (`persistSession: false`) : même si l'admin est connecté
  dans le même navigateur, elle reste anonyme et ne reçoit pas les indices cachés. Seule la page avec
  `<html data-page="admin">` utilise la session. Elle filtre aussi `visible` côté client, par sécurité.
- `/admin/` n'est pas lié depuis la page publique et a `noindex`. Ce n'est pas une protection en soi : c'est la connexion qui protège.

## Temps réel

`onLiveUpdate()` (dans `js/supabase.js`) écoute sur un canal unique (`CHANNEL` dans `config.js`) :
1. un **broadcast `refresh`** envoyé par l'admin après chaque action (fiable, y compris quand un indice est caché,
   car la RLS empêcherait le public de recevoir l'événement Postgres correspondant) ;
2. les **changements Postgres** sur les 3 tables (`settings`, `screens`, `screen_views`) ;
3. un **polling de secours** toutes les 30 s (`FALLBACK_POLL_MS`) + rafraîchissement au retour sur l'onglet.

À chaque signal, la page recharge tout (max ~20 screens, c'est léger) et re-rend la galerie et la visionneuse ouverte.

## Mise en place (une seule fois)

1. **Créer le projet Supabase** : https://supabase.com → *Start your project* → connexion GitHub → *New project*
   (plan Free, région Europe, note le mot de passe de la base).
2. **Créer le schéma** : *SQL Editor* → *New query* → coller tout `supabase/schema.sql` → *Run*.
   (Le script est ré-exécutable : on peut le relancer sans erreur.)
3. **Désactiver les inscriptions** : *Authentication* → *Sign In / Providers* → décocher *Allow new users to sign up*.
4. **Créer le compte admin** : *Authentication* → *Users* → *Add user* → *Create new user*
   (e-mail + mot de passe, cocher *Auto Confirm User*).
5. **Récupérer les clés** : *Project Settings* → *API* (ou *API Keys*) → copier l'URL du projet et la clé
   `anon` (ou `publishable`) dans `js/config.js`.
6. **Tester en local** (les modules ES ne marchent pas en `file://`) :
   - VS Code : extension **Live Server** → clic droit sur `index.html` → *Open with Live Server* ;
   - ou en terminal : `npx serve .` puis ouvrir l'URL affichée. Admin : `http://localhost:xxxx/admin/`.
7. **Mettre en ligne sur GitHub Pages** :
   - créer un dépôt (ex. `havre-des-cimes`), pousser le dossier ;
   - *Settings* → *Pages* → *Source : Deploy from a branch* → branche `main`, dossier `/ (root)` ;
   - le site est en ligne sur `https://<pseudo>.github.io/havre-des-cimes/` et l'admin sur `…/havre-des-cimes/admin/`.
   - Alternative sans Git : Netlify → *Add new site* → *Deploy manually* → glisser-déposer le dossier.

## Utilisation pendant l'évènement

- **Préparer** : *+ Nouveau screenshot* → choisir l'image. L'outil de cadrage s'ouvre : zoomer fort sur un détail,
  se placer, puis **Définir comme cadrage de départ**. Ajouter ensuite des indices avec *+ Nouvel indice* (en dézoomant
  progressivement) : ils sont cachés par défaut.
- **Deux façons de donner un indice** (après *Indice acheté (−50 PA)*) :
  1. afficher un indice préparé (interrupteur *Visible par les joueurs*) ;
  2. ou dézoomer directement la vignette (*Recadrer / zoomer* → *Appliquer ce cadrage*) : le départ reste mémorisé.
- **Un screenshot est trouvé** : interrupteur *Résolu*.
- **Après une répétition** : *Tout réinitialiser* remet tout dans l'état de départ.

## Conventions pour les évolutions

- Rester en **vanilla JS + modules ES**, sans build. Toute logique partagée va dans `js/supabase.js`.
- Toute action admin passe par `run(action, message)` dans `admin.js` : indicateur de chargement, rechargement,
  **broadcast `refresh`** et toast. Ne pas l'oublier, sinon les joueurs ne verront pas le changement immédiatement.
- Après toute modification de l'ordre des vues, appeler `normalizeViews()` (garde les positions 0..n et force
  la vignette visible). Idem `normalizeScreens()` pour l'ordre des screens.
- Toute modification de cadrage doit **regénérer l'image** via `uploadRender()` (sauf retour au départ, qui réutilise
  `start_image_path`) et supprimer l'ancienne image si elle n'est plus référencée (jamais `start_image_path` tant qu'il sert).
- La géométrie du cadrage vit uniquement dans `js/crop.js` : l'aperçu (CSS) et le rendu (canvas) doivent rester identiques.
- Monnaie : toujours manipuler des **PA entiers** ; l'affichage passe par `moneyHTML()`.
- Cagnotte publique : `.pot-floating` (fixe en haut à droite, z-index 50 < visionneuse 100, masquée via `body.no-scroll`).
  L'admin garde le bandeau `.pot-band`.
- Style : variables CSS en tête de `css/style.css` (`--wow-yellow`, `--gold`, pierres…). Pleine largeur,
  pas de bordures latérales ; seules les bandes ont un padding interne de 12 px.
- Tout changement de schéma se fait dans `supabase/schema.sql` (et s'exécute à la main dans le SQL Editor).
- Textes de l'interface en **français**.

## Idées d'améliorations

- Ajouter un titre ou une réponse privée par screenshot (table séparée lisible seulement par l'admin, pour ne pas la divulguer via la RLS).
- Remplacer l'image source d'un screen en conservant les cadrages (re-rendu de toutes les vues).
- Glisser-déposer pour réordonner les screenshots.
