# Carnet de voyage — consignes pour les assistants IA

À lire avant toute modification. Le mode d'emploi est dans [README.md](README.md), le format des fichiers de voyage
dans [FORMAT.md](FORMAT.md).

## À quoi sert l'appli

Pendant un voyage, chaque voyageur retrouve sur son téléphone, **sans réseau**, tout ce dont il a besoin : où aller, à
quelle heure, avec quelle référence, et qui appeler.

Elle est utilisée par une famille, sur Android surtout et sur iPhone, par des personnes qui ne sont pas techniciennes.
Une seule personne prépare le voyage, avec l'aide d'un assistant IA, puis le transmet aux autres.

## Objectifs, par ordre de priorité

Quand deux objectifs se contredisent, le plus haut dans la liste l'emporte.

1. **Lisible hors ligne.** Toute information du voyage s'affiche sans réseau. Ce qui a besoin du réseau (météo, cartes,
   suivi des vols, liens) est un plus, jamais le seul accès à une information.
2. **Rien de privé ne sort du téléphone.** Ni compte, ni serveur, ni mesure d'audience. Le voyage et les saisies
   restent sur l'appareil ; ils ne partent que si l'utilisateur les envoie lui-même (fichier, QR codes).
3. **Aucune saisie perdue.** Une mise à jour de l'appli ou un nouvel import du voyage garde les notes et les cases
   cochées. Un enregistrement qui échoue est signalé.
4. **Une page générique.** La page publiée ne contient aucun voyage. Tout ce qui est propre à un voyage est dans son
   fichier JSON ; le code ne connaît aucune destination.
5. **Un fichier de voyage qu'une IA sait écrire.** FORMAT.md suffit à produire un fichier correct à partir de
   réservations, et l'appli refuse à l'import un fichier incorrect en disant pourquoi.
6. **Simple à l'usage.** Peu d'écrans, des mots courants en français, utilisable d'une main sur un petit écran.

## Ce que l'appli ne fait pas

- Elle ne réserve rien, ne paie rien et n'envoie aucune alerte.
- Elle ne remplace pas les applis spécialisées (dépenses, photos, suivi de vol, cartes) : elle y renvoie par un lien.
- Elle ne synchronise pas les téléphones entre eux.
- Elle ne sert pas à préparer le voyage : le fichier se prépare ailleurs.

Une demande qui va contre un de ces points se discute avec l'utilisateur avant d'écrire du code.

## Comment c'est construit

Des fichiers statiques servis tels quels par GitHub Pages, sans dépendance à installer ni étape de construction.

| Fichier | Rôle |
| --- | --- |
| `index.html` | La page, les styles, et des consignes cachées pour les IA qui lisent la page |
| `depart.js` | Démarrage et mise à jour |
| `app.js` | Toute l'appli : import et contrôle du fichier, affichage, saisies, partage |
| `sw.js` | Cache hors ligne |
| `exemple.json` | Voyage d'exemple, inventé |
| `controle.mjs` | Contrôles avant publication |

- La politique de sécurité de la page n'autorise que ses propres scripts : toute bibliothèque est copiée dans le
  dépôt avec sa licence.
- Les fichiers de voyage sont gardés dans IndexedDB ; les notes, les cases et les préférences dans localStorage.

## Règles pour modifier

- **D'abord le fichier de voyage.** Un besoin propre à un voyage se règle dans son JSON, pas dans le code.
- **Pas un type de bloc par usage.** Avant d'en créer un, vérifier qu'un champ d'un bloc existant ne suffit pas. Les
  informations pratiques vont ensemble dans une seule liste.
- **Les anciens fichiers continuent de marcher.** Un champ nouveau est facultatif.
- **Le format et sa doc changent ensemble** : `app.js` (affichage et contrôle d'import), FORMAT.md, `exemple.json`, les
  consignes cachées d'`index.html`, et README.md si l'usage change.
- **Vérifier avant d'écrire.** Un lien vers une appli ou un site est essayé ; une règle officielle (douane, visa) est
  lue à sa source, et ce qui reste incertain est dit.
- **Toute logique nouvelle a son contrôle** : un `console.assert` dans `app.js` ou un test dans `controle.mjs`.
- **Android et iPhone.** Ce qui diffère entre les deux (boutiques, Wallet, lecture des QR codes) est traité des deux
  côtés.

## Rien de personnel dans ce dépôt

Le dépôt est public. Il ne contient ni fichier de voyage réel, ni nom, ni destination, ni date, ni numéro de
réservation, ni montant, ni coordonnée. L'exemple est inventé. Les voyages réels restent hors du dépôt ; `controle.mjs`
cherche les mots de `.claude/mots-prives.txt` (fichier local, non publié) dans tout ce qui sera publié.

N'ajouter au dépôt que des fichiers nommés un par un, jamais tout le dossier d'un coup.

## Publier

1. Augmenter le numéro de version aux trois endroits : `app.js` (`APP`), `version.json`, `sw.js` (`carnet-vN`).
2. `node controle.mjs` doit réussir.
3. Ouvrir la page en local, importer l'exemple, et vérifier que la console ne montre aucune assertion en échec
   (`controle.mjs` ne les exécute pas).
4. Pousser sur `main`, puis vérifier que la version en ligne est la nouvelle.

Dire à l'utilisateur ce qui n'a été essayé que dans un navigateur d'ordinateur : rien ne vaut un essai sur un vrai
téléphone.

## Un travail est fini quand

- il marche sans réseau, ou dit clairement qu'il lui en faut ;
- l'exemple et un ancien fichier de voyage s'importent toujours ;
- la doc dit la même chose que le code ;
- les contrôles passent et rien de privé n'est entré dans le dépôt.
