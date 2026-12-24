# Carnet de voyage

Une appli web pour téléphone qui réunit tout un voyage au même endroit : trajets, hébergements, programme jour par
jour, liens utiles, notes et cases à cocher. Elle s'installe sur l'écran d'accueil et fonctionne sans réseau.

**Ouvrir l'appli : <https://neissa.github.io/carnet-voyage/>**

## Comment ça marche

- La page ne contient aucun voyage. Chaque voyage est un fichier JSON que l'on importe sur son téléphone.
- Tout reste sur le téléphone : il n'y a ni compte ni serveur. Les notes et cases cochées ne quittent pas l'appareil.
- Un voyage passe d'un téléphone à l'autre par fichier ou par une série de QR codes, même sans réseau.

## Installer

1. Ouvrir l'adresse ci-dessus dans Chrome (Android) ou Safari (iPhone).
2. Menu du navigateur, puis « Ajouter à l'écran d'accueil ». Sur iPhone, c'est aussi ce qui empêche Safari
   d'effacer les saisies d'une appli restée longtemps fermée.
3. Dans l'appli, « Importer un voyage » ou « Essayer avec un exemple ».

## Utiliser pendant le voyage

- **Dépenses et photos.** Sur l'accueil, « Mes liens » propose d'ajouter le groupe de dépenses (Tricount, Splitwise) et
  l'album photo partagé (Google Photos). Créez-les, copiez leur lien de partage, collez-le : il reste à portée de main.
- **Trajets.** Chaque trajet porte l'icône de son transport : train, avion, voiture ou bus.
- **Vols.** Sous chaque vol dont le numéro est connu, « Suivre le vol en direct » ouvre FlightAware ou Flightradar24 sur ce
  vol. Il faut du réseau, et le carnet n'envoie pas d'alerte.
- **Applis.** Dans Paramètres, « Choisir mes applis » les range par catégories (train, taxi, location de voiture, hébergement,
  dépenses…). Décochez celles que vous n'avez pas : elles ne sont plus proposées. À côté de chacune, un lien vers le Play Store
  (Android) ou l'App Store (iPhone) permet de l'installer.
- **Sans réseau.** Tout ce qui est écrit dans le voyage se lit partout. Avant de partir, vérifiez que chaque réservation y
  figure en entier : référence, adresse, heures, téléphone. Un lien seul ne s'ouvrira pas sans réseau.
- **Notes.** Numéros de chambre, code Wi-Fi et remarques s'écrivent directement dans le carnet.

## Créer son voyage

Le format du fichier est décrit dans [FORMAT.md](FORMAT.md), avec un exemple complet ([exemple.json](exemple.json))
et un prompt prêt à copier pour le faire produire par un assistant IA à partir de ses réservations. Donnez-lui les
confirmations complètes (mails et pièces jointes) : ce sont elles qui rendent le carnet utilisable hors ligne.
À l'import, l'appli contrôle le fichier et dit ce qui ne va pas.

## Limites

- Les fichiers de voyage sont gardés dans la grande mémoire du navigateur (IndexedDB), les notes et cases cochées
  dans la petite (environ 5 Mo). L'appli prévient si un enregistrement échoue.
- La météo, les aperçus de carte et les liens ont besoin du réseau.

## Développement

Pas de dépendance à installer ni d'étape de construction : `index.html`, `depart.js`, `app.js` et `sw.js` sont servis tels quels.
Avant de publier, changer le numéro de version aux trois endroits (`app.js`, `version.json`, `sw.js`), puis :

```
node controle.mjs
```

La lecture des QR codes sur iPhone utilise [jsQR](https://github.com/cozmo/jsQR) (licence Apache 2.0, voir
`jsqr.LICENSE.txt`).
