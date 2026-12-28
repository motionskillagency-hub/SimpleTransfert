# SimpleTransfert

Utilitaire Windows natif (Tauri v2, Rust, HTML/CSS/JavaScript sans framework) pour transférer photos, vidéos et documents entre un smartphone (WPD/MTP) et un disque local ou externe, avec éjection sécurisée des SSD et clés USB. Fonctionne entièrement en local.

**Télécharger** : [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases)

![Aperçu annoté de SimpleTransfert](docs/SimpleTransfert.png)

## Flux Source → Destination

1. **Source (gauche)** : choisissez un téléphone (WPD) ou un volume (`Nom (X:)`), naviguez, puis cochez les fichiers à copier.
2. **Destination (droite)** : choisissez le disque ou le dossier cible.
3. **Copier vers la destination** : l'application lit les cases réellement cochées dans la grille source (lecture DOM des tuiles `data-path`), fige cette liste, puis la transmet à la copie. Les fichiers déjà présents sont ignorés et comptés dans le journal ; les erreurs sont consignées une par une avec leur chemin.

Correctif de sélection : la liste copiée provient désormais de l'état visible de la grille et non d'un ensemble interne, ce qui évite de copier un fichier d'un dossier précédent.

## Fonctionnement

- **Double panneau** : source à gauche, destination à droite. Chaque volume est affiché sous la forme `Nom (Lettre:)`, sans doublon entre la vue WPD et la vue disque.
- **Basculement automatique vers les appareils WPD** : un téléphone détecté est proposé dans le sélecteur de gauche et sa racine est chargée directement, sans passer par le clic droit → Actualiser.
- **Garde système ciblée sur `C:\`** : la racine de `C:\` et les dossiers système protégés (`Windows`, `Program Files`, `Program Files (x86)`, `ProgramData`, `System Volume Information`, `$Recycle.Bin`, `Recovery`, `PerfLogs`, `inetpub`) ne peuvent être ni copiés ni supprimés. Les sous-dossiers utilisateur restent accessibles en lecture et en copie.
- **Fichiers verrouillés Windows** : `NTUSER.DAT*`, `pagefile.sys`, `swapfile.sys`, `hiberfil.sys` et `DumpStack*` sont exclus automatiquement. Les erreurs `os error 32` (fichier verrouillé) sont ignorées silencieusement dans les aperçus et les miniatures.
- **Éjection** : les volumes avec lettre (clés USB, SSD) s'éjectent par Windows (`CM_Request_Device_EjectW`) avec vérification de disparition du lecteur. Un téléphone, sans lettre de lecteur, se débranche simplement une fois les transferts terminés.
- **Journal d'activité** : chaque transfert, erreur et action importante est consigné.

## Nouveautés de la version 0.2.0

- **Lecture seule iOS** : un iPhone ou iPad exposé en lecture seule est signalé par un badge « Lecture seule iOS ». Le bouton « Copier vers le téléphone », le glisser-déposer vers l'appareil et l'envoi sont bloqués avec un message explicite.
- **Intégrité des fichiers** : la copie utilise en priorité le nom d'origine (`WPD_OBJECT_ORIGINAL_FILE_NAME`) afin de conserver l'extension. Si l'extension manque, elle est déduite des premiers octets du fichier, avec détection HEIC/HEIF (`ftyp` heic, heix, mif1) en plus de JPEG, PNG, GIF, WEBP et BMP.
- **Exécution automatique Windows (session)** : une option désactive l'Exécution automatique pendant la session (`DisableAutoplay`). La valeur d'origine est sauvegardée dans `autoplay-backup.json`, restaurée à la fermeture de l'application, et restaurée au démarrage suivant si l'application s'est arrêtée brutalement. Un bouton « Restaurer Exécution automatique » permet de la rétablir à tout moment.

## Fonctions principales

- **Aperçu vidéo** : un clic sur l'œil lance la lecture. La vidéo est copiée temporairement, puis supprimée à la fermeture de l'aperçu. Le dossier temporaire est purgé au démarrage et à la fermeture.
- **Miniatures** : les miniatures fournies par le téléphone (WPD) sont affichées ; à défaut, un pictogramme sert de repli.
- **Tri par date** : « Plus récent » et « Plus ancien » utilisent la date de prise de vue, ou à défaut la date de création ou de modification.
- **Repères de doublons** : une carte mémoire verte signale un fichier déjà transféré ou déjà présent dans la destination. Avant une copie, vous choisissez d'ignorer les doublons ou de tout copier.
- **100 % local** : aucun serveur externe, aucune télémétrie. Les vérifications de mise à jour interrogent seulement GitHub Releases.

## Limitations connues

- L'envoi depuis le panneau de droite vers un disque local affiché à gauche n'est pas encore disponible ; il est prévu pour une prochaine mise à jour.
- Le comportement avec iPhone et iPad (lecture seule, copie HEIC) reste à confirmer sur appareil réel.
- L'exécutable portable `simple-transfert.exe` ne se met pas à jour seul.

## Installation (Windows 10 et 11)

Les fichiers de la version 0.2.0 sont disponibles sur la page [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases) :

- `SimpleTransfert_0.2.0_x64-setup.exe` : installateur NSIS (recommandé) ;
- `SimpleTransfert_0.2.0_x64_en-US.msi` : installateur MSI ;
- `simple-transfert.exe` : exécutable portable, sans installation.

1. Téléchargez l'installateur ou l'exécutable portable.
2. Lancez-le et suivez les étapes.
3. Pour un téléphone Android, branchez-le en USB, déverrouillez-le et choisissez « Transfert de fichiers » (MTP). Pour un iPhone ou un iPad, déverrouillez-le et approuvez l'ordinateur ; l'accès peut être en lecture seule.

## Compilation (Tauri v2)

Prérequis : Rust (rustup), Microsoft C++ Build Tools, WebView2 et le CLI Tauri (`cargo install tauri-cli --version "^2"`).

```
cargo tauri dev        # lancement en développement
cargo tauri build      # génération de l'exécutable et des installateurs
```

Le script `scripts/build-test.ps1` compile l'exécutable sans installateurs. Le script `release.ps1` (ou `build-release.cmd`) met à jour la version et lance le build de publication.

## Mise à jour

Au démarrage, l'application vérifie les Releases GitHub. Si une version est disponible, une fenêtre propose de l'installer (Oui / Non / Plus tard).

L'installation automatique est prévue pour les installateurs NSIS et MSI. L'exécutable portable ne se met pas à jour seul : téléchargez la nouvelle version à la main.

## Statut

Version 0.2.0. Le comportement avec iPhone et iPad (lecture seule, copie HEIC) reste à confirmer sur appareil réel.

## Licence

SimpleTransfert est distribué sous licence **GNU General Public License v3.0** (GPL-3.0). Le texte complet est dans le fichier [LICENSE](LICENSE). Toute modification redistribuée doit rester sous GPL-3.0.

## Documentation

- [SECURITY.md](SECURITY.md) : signaler une faille de sécurité en privé.
- [CONTRIBUTING.md](CONTRIBUTING.md) : proposer une correction ou une *Pull Request*.

## Contact

motionskillagency@gmail.com
