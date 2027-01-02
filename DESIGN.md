# Le design d'Aperçus : la régie

Ce que le panneau (`panel/`) suit pour son allure et ses mots. Les valeurs sont dans `panel/panel.css` (les variables en tête de fichier), les composants et leurs fiches dans le [design system](https://claude.ai/artifact/Sh6pZTGpeMVKAWZKXoVmBb). À lire avant de toucher à une page du panneau.

Aperçus est le panneau où chaque pull request de Capi et de Temply a sa copie de l'app : tu l'ouvres, tu la testes, tu fusionnes ou tu fais corriger. Il sert surtout au téléphone, d'une main.

## L'idée : la régie

L'icône d'Aperçus est une mire de télévision, l'image qu'on montre avant que le programme passe à l'antenne. Tout le panneau en découle : c'est la régie où l'on regarde un programme avant de le diffuser.

- **La couleur est un signal.** Les couleurs de la mire (`signal-*`) ne servent qu'à dire un état. Tout le reste est en noir et en blanc cassé (`ink`, `ground`, `surface`, `fill`).
- **Des aplats.** Aucun dégradé, aucune ombre, aucune lueur, aucun flou. Une carte se détache par son fond `surface` sur `ground`, pas par un contour ni une ombre.
- **Des coins presque vifs.** `radius-sm` pour ce qui signale, `radius-md` pour ce qu'on touche, `radius-lg` pour ce qui contient. Rien de rond, aucune pilule.
- **Un repère se lit comme un compteur.** Numéro de pull request, commit, durée, nombre : en `text-meta` (IBM Plex Mono).

## Parler

- Français, tutoiement, mots de tous les jours. Une carte porte le titre et la phrase que la pull request donne dans sa section « Aperçu ».
- Un bouton est un verbe : « Tester », « Fusionner », « Corriger », « Annuler », « Effacer ». Sur une carte, il dit aussi sur quoi il agit, parce qu'elle a deux choses : « Démarrer le serveur », « Ouvrir le site », « Créer l'app Expo », « Ouvrir l'app ».
- Un état est un mot : « À valider », « Prête », « Construction », « Démarrage », « Échec des images », « Suppression ».
- Une attente se lit dans le bouton lui-même : il se remplit en `filling` et dit ce qu'il fait et le temps qui reste, « Démarrage ~40 s ». Le même bouton est « Démarrer le serveur », puis l'attente, puis « Ouvrir le site » ; « Créer l'app Expo » suit la même règle. Le temps se compte sur les derniers démarrages mesurés, jusqu'à « Ouvrir le site », et avance chaque seconde. Dépassé, il dit « bientôt », jamais un temps négatif ni un bouton plein.
- Un démarrage complet montre ses étapes sous le titre : Construction, Images, Données, Site. Un réveil n'en a pas.
- Un échec dit pourquoi en une phrase, puis « Réessayer » et « Corriger ». Un échec des images se répare sur GitHub : « Voir l'erreur », sans « Réessayer ».
- Un avis est une phrase entière qui dit la conséquence : « Jeton GitHub expiré : la fusion est coupée. », « GitHub ne répond pas pour Capi : rien ne démarre pour l'instant. », « Sans jeton GitHub, la liste se met à jour toutes les 7 min. »
- Quand une action manque, dire pourquoi à sa place : « Pas encore à valider : la fusion viendra quand la pull request sera prête. »
- Aucun emoji, nulle part. Pas de point d'exclamation. Guillemets français avec espaces insécables.

## Couleur

- Page sur `ground`, cartes, étapes et avis sur `surface`, boutons secondaires et pistes sur `fill`.
- Texte en `ink`, texte secondaire en `muted`. Seul lien coloré : `link`, pour le numéro de pull request et l'anneau de focus.
- Le bouton plein est en `ink` avec `on-ink` : noir sur clair, blanc cassé sur sombre. Il est réservé à ce qui s'ouvre : « Ouvrir le site », « Ouvrir l'app » ou son « Code QR ». Ce qui met en route (« Démarrer le serveur », « Créer l'app Expo ») a un filet `ink`, sans fond plein.
- Les signaux, toujours en fond de pastille avec une icône en `on-signal` et un mot à côté :

| Token            | Sens                                                             |
| ---------------- | ---------------------------------------------------------------- |
| `signal-yellow`  | À toi : à valider, jeton qui expire, vérification en retard      |
| `signal-green`   | Prêt. Aussi le fond de « Fusionner » et de l'interrupteur allumé |
| `signal-cyan`    | En préparation : construction, démarrage, nouvelle version       |
| `signal-red`     | Échec                                                            |
| `signal-magenta` | L'apparence d'un aperçu (Dév, Staging)                           |
| `signal-grey`    | Sans urgence : suppression                                       |

- `filling` est le cyan adouci pour porter du texte en `ink` : il ne sert qu'au bouton qui se remplit.
- N'écris jamais de texte en couleur signal, et n'écris sur une couleur signal que « Fusionner ». Le jaune, le cyan et le vert sont trop clairs pour porter du texte sur `surface`.
- Le rouge qui porte du texte est `danger` avec `on-danger`, pas `signal-red`.
- Le vert et le rouge de la mire ont presque la même clarté : ne compte jamais sur eux seuls. La coche, la croix et le mot font la différence.
- Le sombre suit le système. Les `signal-*` sont les mêmes dans les deux thèmes.

## Typographie

- Archivo pour tout le texte (`--font-sans`), IBM Plex Mono pour les repères (`--font-mono`). Les deux sont dans `panel/fonts/`, servies par le panneau lui-même.
- Le nom « Aperçus » (`text-wordmark`) et les titres de groupe (`text-label`) sont en largeur 112 % (`font-stretch`), comme un bandeau d'antenne. Le reste est en largeur normale.
- Titre de carte en `text-title`, résumé en `text-body` et `muted`, bouton en `text-button`.
- Deux graisses par écran en dehors du nom : 400 pour lire, 600 ou 650 pour agir et nommer.

## Espace et formes

- La liste prend toute la largeur de l'écran, une carte par ligne : deux cartes ne sont jamais côte à côte, leurs hauteurs diffèrent. La page de test reste une colonne de `column` de large.
- Marge de page et de carte : `space-4`. Entre deux cartes et entre les blocs d'une carte : `space-3`. Entre deux boutons : `space-2`.
- Tout ce qui se touche fait au moins `tap` (44 px). Un bouton fait `control` (48 px).
- La page tient sans défilement de côté jusqu'à 320 px.
- À partir de 880 px, la page devient un cadre fixe : l'en-tête en haut sur toute la largeur, les apps dans une colonne de 288 px à gauche sous leur titre « Apps », tous deux sur `surface` et bordés d'un filet `edge` ; la liste à droite, sur `ground`. La page elle-même ne défile pas : la colonne des apps et la liste défilent chacune pour soi. Sur un téléphone, c'est la page qui défile.

## Icônes

Un seul jeu, dessiné pour le panneau et écrit dans la page (`<svg class="ico">`) : grille de 24, trait de 2, bouts carrés, angles vifs, `currentColor`. 18 px dans un bouton, 14 px dans une pastille.

| Icône                                             | Sens                                                     |
| ------------------------------------------------- | -------------------------------------------------------- |
| flèche en biais                                   | sortir du panneau : « Ouvrir », « Voir la pull request » |
| liste cochée                                      | « Tester »                                               |
| branches                                          | « Fusionner »                                            |
| crayon                                            | « Corriger »                                             |
| flèche droite                                     | à toi                                                    |
| coche, sablier, lecture, boucle, croix, corbeille | les états                                                |
| clé                                               | le jeton de fusion                                       |
| téléphone                                         | l'app mobile, dans Expo Go                               |
| plus                                              | « Créer l'app Expo »                                     |
| code en carrés                                    | le code QR de l'app, sur un ordinateur                   |
| carré rouge plein, corbeille rouge                | arrêter le serveur, supprimer l'app Expo                 |
| trois points                                      | le reste d'une carte                                     |

Jamais d'emoji à la place d'une icône. Jamais d'icône sans son mot, sauf le retour, l'ouverture d'une étape, le bouton d'un réglage, dont le mot est juste à côté, et sur une carte les trois points, le carré rouge, la corbeille et la flèche qui démarre puis ouvre ; ils ont un `aria-label`.

## Les écrans

- **Accueil, « Tout ».** Tous les aperçus de toutes les apps, rangés par ce qu'ils te demandent : « À valider », « En préparation », « Prêtes », « En échec ». C'est la page qui s'ouvre.
- **Une app.** La même liste, pour une seule app. On y va par le choix de l'app, toujours visible sous l'en-tête. Il n'y a plus de menu à part.
- **Le clavier** (ordinateur) : `/` cherche, `J` et `K` changent de carte, `D` démarre, `O` ouvre, `A` arrête, `?` montre la liste.
- **Tester.** Les étapes d'un aperçu, qu'on coche en touchant leur numéro (retenu sur l'appareil, jusqu'à la version suivante), et en bas « Ouvrir l'aperçu » et « Fusionner ».

## Une carte, de haut en bas

1. Où ça en est : l'état, puis le repère (`#1388 · a1b2c3d`), et seuls au bout de la ligne les trois points. Sur un téléphone, le commit s'efface.
2. Ce que c'est : le titre, sa phrase.
3. Son bandeau, sur fond `fill`, une ligne par chose :
   - **le serveur** : « Démarrer le serveur » quand il est éteint ; quand il tourne, « Ouvrir le site » et, au bout, le carré rouge qui l'arrête ; en route, le bouton qui se remplit (« Démarrage ~40 s ») ;
   - **l'app Expo**, pour un projet qui en a une : « Créer l'app Expo » ; une fois créée, « Ouvrir l'app » sur un téléphone ou « Code QR » sur un ordinateur, et, au bout, la corbeille qui la supprime ; en route, « Création ~3 min » ;
   - « Fusionner » quand c'est à valider (ou son état, grisé).

   Les deux ne dépendent pas l'un de l'autre : l'app se crée et s'ouvre serveur éteint, sauf quand elle parle à ce serveur, ce que la carte dit alors. Sur un écran large, le bandeau passe à droite de la carte, en colonne de 340 px : le même dessin que sur un téléphone, à côté du texte. Les trois points sont alors au bout de la première ligne du texte, et les cases s'ouvrent dessous sur toute la largeur.

4. Derrière les trois points, tout le reste, sous le bandeau : une case par action, sur `ground`, avec quelques mots qui la disent et sa commande au bout. Le bouton ne répète pas ces mots : il ne porte que son icône. D'abord ce qu'on fait (« Tester », « Corriger »), puis les réglages (connexion et données démo, « Régénérer Expo »).

Les cases ont toutes la même taille : quatre par ligne sur un ordinateur, deux sur une tablette, empilées sur un téléphone. Une question ou une raison prend deux places. Ce qui n'a qu'un choix possible n'est pas un réglage : il n'est pas montré.

Demander de fusionner remplace le bandeau par la question. En échec, la ligne du serveur porte « Réessayer » et « Corriger ».

## Les places et les aperçus à la demande

- En haut de la liste, **les places** du serveur : une case par place, verte quand un aperçu tourne, et la règle en une phrase (« Un aperçu s'éteint seul 2 h après ta dernière ouverture. »).
- Un aperçu est **éteint** par défaut. « Démarrer le serveur » l'allume et ne l'ouvre pas : « Ouvrir le site » prend sa place dès qu'il répond. Le bouton dit déjà le temps qu'il faut (« ~40 s »), une fois un démarrage mesuré.
- Tout ce qui sort du panneau (le site, GitHub, Claude) s'ouvre dans un nouvel onglet.
- « Éteints » montre les 5 derniers modifiés ou arrêtés, puis « Voir les 12 autres ».
- La cloche, dans l'en-tête, prévient cet appareil quand un site est prêt ou n'a pas pu démarrer ; pleine quand c'est actif. Sur iPhone, seulement depuis l'écran d'accueil.
- L'image du site (56 × 70) est à droite du titre, dès qu'une a été prise ; sans elle, la carte ne change pas.
- « Chercher », dans l'en-tête, suit chaque lettre : titre, phrase, numéro, app, sans accents ni majuscules. Ce qu'on cherche reste quand on agit sur une carte.
- Le repère dit quand la pull request a changé : `#1388 · il y a 2 h`.
- Éteint et à valider, il garde sa carte pleine, en haut de la liste (« À valider · éteint »). Les autres ont une carte en creux (un filet, pas de fond), comme une place libre, sous « Éteints ».
- Un aperçu qui tourne dit quand il s'éteint (« S'éteint dans 1 h 20 »). Sous une heure, « Prolonger » lui rend son temps entier.
- À côté de « Démarrer le serveur », la flèche en biais démarre puis ouvre : un nouvel onglet montre ce qui reste, et devient le site.
- Ce qui est en route reste visible en bas de l'écran tant que sa carte ne l'est pas ; y toucher mène à la carte. Prête hors de l'écran, un bandeau vert le dit, avec « Ouvrir le site ». L'onglet du navigateur dit le même temps : « ~40 s · Aperçus ».
- Arrêter n'a pas de question : la carte pâlit et un bandeau en bas laisse cinq secondes pour « Annuler ». Quitter la page confirme l'arrêt. « Tout arrêter » est dans les places, dès que deux tournent.
- Le carré rouge est au bout de la ligne du serveur dès qu'il tourne ou se prépare ; sur une carte qui attend une place, il la retire de l'attente.
- Quand toutes les places sont prises, « Démarrer le serveur » demande d'abord, dans le bandeau, en nommant l'aperçu qui attendra.
- Les groupes, dans l'ordre : Épinglés (par « Épingler en haut », derrière les trois points), À valider (éteints compris), En marche, En préparation, En échec, En cours de suppression, En attente, Éteints.

## Mouvement

- **Ce que tu touches reste sous tes yeux.** Quand une carte change de groupe, c'est la liste qui défile : la carte touchée garde sa hauteur à l'écran, et on reste sur la même page (« Tout » reste « Tout »).
- Une carte qui change de place glisse depuis l'ancienne (360 ms, sans rebond). Une nouvelle apparaît en 200 ms. Une carte dont l'état change allume son contour dans la couleur du nouvel état, puis l'éteint (1,6 s).
- Les trois points déplient la carte (280 ms), ce qui est dessous glisse.
- Au doigt, une carte se pousse : à droite « Démarrer », à gauche « Arrêter ». Le mot est dessous, il s'allume quand lâcher suffit ; sans rien à faire de ce côté, la carte résiste.
- « Ça travaille » : la pastille d'attente qui clignote par crans, la piste qui avance (sous un bouton qu'on vient de toucher, à côté d'un réglage en cours d'application). Une carte pas encore arrivée montre ses blocs, qui clignotent de la même façon. Pas de roue qui tourne, pas de reflet qui glisse.
- Rien d'autre ne bouge, rien ne rebondit. Un appui décale le bouton d'un pixel.
- Avec « réduire les animations », rien ne glisse ; le contour et le temps restent.

## Ce que le panneau impose

- Des liens et des formulaires : tout marche sans script. Un état ouvert (réglages, confirmation) est dans l'adresse (`?reglages=`, `?merge=`, `?reset=`).
- Un seul script, `panel/panel.js`, servi par le panneau : il écoute le flux `/events` et remplace sur place ce qui a changé, sans recharger la page ; un lien ou un bouton du panneau répond tout de suite (sa piste, les blocs des cartes) puis montre la réponse sur place. La page ne dit rien de la prochaine vérification : seulement « Hors ligne » quand le flux est perdu, et un avis quand la liste a du retard. Aucun script écrit dans la page, aucun venu d'ailleurs. Sans lui, la page se recharge seule à chaque vérification.
- Aucun style en ligne (`style=""`) : la politique de sécurité du panneau le refuse. Toute variation est une classe (`.meter i.on`, `.s-wait`).
- Polices et images servies par le panneau lui-même, rien d'un autre site.
- Anneau de focus : 3 px en `link`, décalé de 2 px, sur tout ce qui se touche.
