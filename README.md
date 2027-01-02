# Aperçus

Chaque pull request ouverte a sa propre copie de l'app sur le serveur, avec des données de démo, à `https://<projet>-pr-<numéro>.gbodin.cloud`. Un seul panneau, `https://apercus.gbodin.cloud`, s'ouvre sur « Tout » : les aperçus de toutes les apps, ceux à valider d'abord, avec un onglet par app : ouvrir, tester, fusionner, corriger. Son allure et ses mots : [`DESIGN.md`](DESIGN.md). Tout est réservé au tailnet.

Ce moteur vient de Capi (`deploy/preview.sh` et `deploy/preview-panel/`). Il sert maintenant plusieurs projets.

## Comment ça marche

```text
push sur une PR (jamais un fork)
  └─ GitHub : preview.yml du projet, qui appelle celui de ce dépôt
       construit, contrôle et pousse les images pr-<n>-<commit>

sur le serveur, toutes les 30 s (apercus.timer, utilisateur deploy)
  └─ bin/apercus sync, pour chaque projet de projects/
       lit les PR ouvertes, partage les places, retire, éteint, puis allume ou déploie
```

- **Le serveur vient chercher** : aucun workflow n'a de clé du serveur. Le moteur et les réglages viennent du `main` de ce dépôt, les fichiers Docker du `main` du projet. Une PR n'apporte que des images.
- **Éteints par défaut** : le panneau liste toutes les PR ouvertes du dépôt, et rien ne tourne sans le propriétaire. « Démarrer le serveur » allume un aperçu, « Ouvrir le site » l'ouvre. Il s'éteint seul 2 h après la dernière ouverture (`PREVIEW_SLEEP_AFTER`, en secondes), ou tout de suite par le carré rouge.
- **Éteint ne veut pas dire effacé** : les conteneurs sont arrêtés, sans mémoire ni processeur ; la base et les images restent, donc il se rallume sans tout refaire. Tout est effacé à la fermeture de la PR. Une nouvelle version poussée pendant qu'il dort est installée quand on le rouvre.
- **Tout de suite** : une demande du panneau lance `bin/apercus apply` (`apercus-apply.path`), sans attendre les 30 s. Un arrêt n'attend même pas un déploiement en cours.
- **Places** : 6 aperçus allumés au plus (`MAX_RUNNING`) ; au plafond, la demande la plus ancienne attend une place. `PREVIEW_AUTO_START=review` (les PR `visuel` ou `à-valider`) ou `all` en fait aussi démarrer seuls, 3 au plus (`MAX_PREVIEWS`) : un par projet d'abord, puis les PR `visuel`, puis les plus récentes.
- **L'app dans Expo Go** : chaque carte d'un projet qui a une app mobile a sa propre ligne, à part de celle du serveur : « Créer l'app Expo », puis « Ouvrir l'app » (sur ordinateur, « Code QR ») et la corbeille qui la supprime ; « Régénérer Expo » est derrière les trois points. Le serveur n'a pas de jeton Expo : il lit l'adresse dans le commentaire du workflow du projet et lui demande de publier ou d'effacer, avec le jeton de fusion. Sans jeton valable, les liens restent mais rien ne se demande.
- **GitHub** : les listes (PR ouvertes, images en construction, commentaires) se lisent avec le jeton de `github.env`, toutes les 30 s. Sans jeton, ou si GitHub le refuse (expiré, dépôt non couvert), GitHub ne donne que 60 réponses par heure à tout le serveur, même pour une liste inchangée : chaque liste n'est alors relue que toutes les 3 min 36 par projet (7 min pour deux), et le panneau le dit. Si la liste des PR ne se lit pas du tout, rien ne change pour ce projet et le panneau l'écrit : « GitHub ne répond pas ».
- **Isolement** : réseau `previews`, jamais celui de la production, et `lib/check-compose-policy.sh` refuse toute configuration qui donnerait l'hôte à un conteneur.
- **Mise à jour** : le serveur suit le `main` de ce dépôt (`bin/update`, toutes les 5 minutes au plus). **Fusionner ici, c'est déployer** : `main` doit être protégé. Seuls les fichiers de `systemd/` se copient à la main.

## Ranger

| Dossier                         | Contenu                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `bin/`                          | `apercus` (le moteur), `update` et `install`                                                                            |
| `lib/`                          | ce que le moteur appelle : lecture des PR, places, liste, contrôle                                                      |
| `projects/`                     | un `.conf` et un `.env` par projet                                                                                      |
| `panel/`                        | le panneau : une page Node sans dépendance, sans secret, sans Docker, son script (`panel.js`) et ses polices (`fonts/`) |
| `systemd/`                      | les minuteurs du serveur                                                                                                |
| `.github/workflows/preview.yml` | le workflow commun des projets                                                                                          |

## Ajouter un projet

1. **Ici**, `projects/<nom>.conf` et `projects/<nom>.env`, sur le modèle de `capi` ou de `temply` (sans données de démo). Le nom : lettres minuscules et chiffres, sans tiret. Son logo : `LOGO_FILE=<chemin .svg ou .png dans le projet>` dans le `.conf`, avec son propre fond (il se pose aussi sur du noir), relu sur son `main` toutes les dix minutes ; sans lui, son onglet montre la première lettre.
2. **Dans le projet**, un `docker-compose.preview.yml` par-dessus celui de production : aucun port, service `web` sur le réseau `previews` sous le nom `<nom>-pr-${PREVIEW_NUMBER}-web`, base de démo.
3. **Dans le projet**, `.github/workflows/preview.yml` :

   ```yaml
   name: Preview
   on:
     pull_request:
       types: [opened, synchronize, reopened]
   permissions:
     contents: read
   concurrency:
     group: preview-${{ github.event.pull_request.number }}
     cancel-in-progress: true
   jobs:
     preview:
       permissions:
         contents: read
         packages: write
         pull-requests: write
       uses: GregoireBDN/apercus/.github/workflows/preview.yml@<commit de main>
       with:
         project: capi
         images: '[{"name":"capi-api","file":"apps/api/Dockerfile"},{"name":"capi-web","file":"apps/web/Dockerfile"}]'
   ```

4. **Pour fusionner depuis le panneau et lire ses listes sans attendre**, le jeton GitHub de `/srv/apercus/github.env` doit couvrir le dépôt du projet : « Pull requests » et « Contents » en écriture, « Actions » en lecture.

5. **Pour ouvrir son app mobile dans Expo Go**, `MOBILE_WORKFLOW=<fichier>` dans son `.conf`. Ce workflow, dans le projet (modèle : `mobile-preview.yml` de Temply) :
   - écrit, en tant que `github-actions[bot]`, un commentaire de PR qui commence par `<!-- mobile-preview -->` (ou `<!-- <projet>-mobile-preview -->`), avec l'adresse `exp://u.expo.dev/…&channel-name=pr-<n>` et une ligne « Commit `abc1234`, serveur https://… » ; après une coupure, `<!-- expo:cut -->` à la place ;
   - répond à l'événement `repository_dispatch` de type `mobile-preview`, dont le `client_payload` est `{ number, do: "publish" | "cut", id }`, et nomme ce run `Expo pr-<number> <do> <id>` : c'est par ce nom que le panneau le suit.

Dans une PR, « ## Aperçu » donne son nom à la carte, et « ## À tester » ses étapes.

## Sur le serveur

```text
/srv/apercus/
  app/          ce dépôt
  capi/pr-12/   un aperçu
  public/       la liste lue par le panneau et le portail
  public/images/  l'image de chaque site, prise par un navigateur sans accès à internet (PREVIEW_PICTURES=0 l'arrête)
  push.pem      la clé des notifications, créée par le moteur ; elle ne sort jamais du serveur
  requests/     ce que le panneau demande, et les appareils à prévenir
  github.env    jeton GitHub (lecture des listes, fusion, Expo) et identité du propriétaire (mode 600)
  panel.env     PANEL_UID et PANEL_GID
```

| Quoi               | Comment (`deploy`, sauf mention)                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Journal            | `journalctl -u apercus -n 50` (`ops`)                                                                                  |
| Lancer maintenant  | `sudo systemctl start apercus` (`ops`)                                                                                 |
| Retirer un aperçu  | `/srv/apercus/app/bin/apercus remove capi 12`                                                                          |
| Réessayer un échec | sur le panneau, « Réessayer »                                                                                           |
| Expo Go en échec   | `journalctl -u apercus -u apercus-apply -n 50` (`ops`) : `403` veut dire que le jeton n'a pas « Contents » en écriture |
| Rien ne démarre    | `journalctl -u apercus -n 50` (`ops`) : « could not read the open pull requests » veut dire que GitHub ne répond pas (souvent le jeton à renouveler, « GitHub refused the token ») |
| Tout arrêter       | `sudo systemctl disable --now apercus.timer` (`ops`)                                                                   |

### Installer

À faire une fois, sur le serveur, après la PR d'`infra` qui ajoute les adresses :

```bash
sudo install -d -o deploy -g deploy /srv/apercus
sudo -u deploy -H git clone https://github.com/GregoireBDN/apercus /srv/apercus/app
sudo /srv/apercus/app/bin/install <copie du dépôt infra>
```

`bin/install` remplace l'ancien système de Capi (`/srv/capi-previews`) : il vérifie tout d'abord, copie le jeton de fusion sans l'afficher, met à jour Caddy et le portail, retire les anciens aperçus, puis lance les nouveaux. Dans les fichiers de Caddy et du portail, il n'ajoute que ce qui concerne les aperçus : ce que le serveur a en plus (une autre app) est gardé. Il s'arrête sans rien changer si ça ne s'applique pas proprement.

- **Coupure** : Caddy redémarre, toutes les apps répondent de nouveau après quelques secondes. Les aperçus reviennent en quelques minutes, avec des données de démo neuves.
- **Revenir en arrière** : `sudo /srv/apercus/app/bin/install --undo`. L'ancien dossier reste dans `/srv/capi-previews.old` ; à supprimer quand tout va bien.

## Tester

```bash
bash test/test-engine.sh # lance aussi test-expo.sh et test-install.sh
bash test/test-compose-policy.sh
node --test panel/server.test.mjs
```

Un faux `docker` remplace le vrai : ni réseau, ni serveur.
