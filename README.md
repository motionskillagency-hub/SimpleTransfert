# SimpleTransfert

SimpleTransfert est une application Windows qui transfère photos, vidéos et documents entre un téléphone connecté en USB et votre PC, un disque dur externe ou une clé USB. Elle fonctionne entièrement en local.

**Télécharger** : [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases)

![Aperçu de SimpleTransfert](docs/capture-accueil-v2.png)

## Nouveautés de la version 0.2.0

- **Lecture seule iOS** : un iPhone ou iPad exposé en lecture seule est signalé par un badge « Lecture seule iOS ». Le bouton « Copier vers le téléphone », le glisser-déposer vers l'appareil et l'envoi sont bloqués avec un message explicite, au lieu d'échouer en silence.
- **Intégrité des fichiers** : la copie utilise en priorité le nom d'origine (`WPD_OBJECT_ORIGINAL_FILE_NAME`) afin de conserver l'extension. Si l'extension manque, elle est déduite des premiers octets du fichier, avec détection HEIC/HEIF (`ftyp` heic, heix, mif1) en plus de JPEG, PNG, GIF, WEBP et BMP.
- **Exécution automatique Windows (session)** : une option désactive l'Exécution automatique pendant la session (`DisableAutoplay`). La valeur d'origine est sauvegardée dans `autoplay-backup.json`, restaurée à la fermeture de l'application, et restaurée au démarrage suivant si l'application s'est arrêtée brutalement. Un bouton « Restaurer Exécution automatique » permet de rétablir la valeur à tout moment.

## Fonctions principales

- **Aperçu vidéo** : un clic sur l'œil lance la lecture. La vidéo est copiée temporairement, puis supprimée dès la fermeture de l'aperçu. Le dossier temporaire est aussi purgé au démarrage et à la fermeture de l'application.
- **Miniatures vidéo** : les miniatures fournies par le téléphone (WPD) sont affichées. Si le téléphone n'en fournit pas, un pictogramme vidéo sert de repli.
- **Tri par date** : « Plus récent » et « Plus ancien » utilisent la date de prise de vue, ou à défaut la date de création ou de modification.
- **Repères de doublons** : une petite carte mémoire verte signale un fichier déjà transféré ou déjà présent dans le dossier de destination. Avant une copie, vous choisissez d'ignorer les doublons ou de tout copier.
- **Journal d'activité** : chaque transfert, erreur et action importante est consigné dans le journal, sans messages répétitifs.
- **100 % local** : aucun serveur externe, aucune télémétrie. Les vérifications de mise à jour interrogent seulement GitHub Releases.

## Installation (Windows 10 et 11)

Les fichiers de la version 0.2.0 sont disponibles sur la page [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases) :

- `SimpleTransfert_0.2.0_x64-setup.exe` : installateur NSIS (recommandé) ;
- `SimpleTransfert_0.2.0_x64_en-US.msi` : installateur MSI ;
- `simple-transfert.exe` : exécutable portable, sans installation.

1. Téléchargez l'installateur ou l'exécutable portable.
2. Lancez-le et suivez les étapes.
3. Pour utiliser un téléphone, branchez-le en USB, déverrouillez-le et choisissez « Transfert de fichiers » (MTP). Pour un iPhone ou un iPad, déverrouillez-le et approuvez l'ordinateur ; l'accès peut être en lecture seule (voir ci-dessus).

## Compilation (Tauri v2)

Prérequis : Rust (rustup), Microsoft C++ Build Tools, WebView2 et le CLI Tauri (`cargo install tauri-cli --version "^2"`).

```
cargo tauri dev        # lancement en développement
cargo tauri build      # génération de l'exécutable et des installateurs
```

Le script `release.ps1` (ou `build-release.cmd`) met à jour la version et lance le build.

## Statut

Le comportement avec iPhone et iPad (lecture seule, copie HEIC) reste à confirmer sur appareil réel.

## Licence

SimpleTransfert est distribué sous licence **GNU General Public License v3.0** (GPL-3.0). Le texte complet est dans le fichier [LICENSE](LICENSE). Toute modification redistribuée doit rester sous GPL-3.0.

## Documentation

- [SECURITY.md](SECURITY.md) : signaler une faille de sécurité en privé.
- [CONTRIBUTING.md](CONTRIBUTING.md) : proposer une correction ou une *Pull Request*.

## Contact

motionskillagency@gmail.com
