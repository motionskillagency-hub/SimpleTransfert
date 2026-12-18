# SimpleTransfert

SimpleTransfert est une application Windows qui transfère photos, vidéos et documents entre un téléphone Android connecté en USB et votre PC, un disque dur externe ou une clé USB. Elle fonctionne entièrement en local.

**Télécharger** : [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases)

![Aperçu de SimpleTransfert](docs/capture-accueil.png)

## Fonctions principales

- **Aperçu vidéo** : un clic sur l'œil lance la lecture. La vidéo est copiée temporairement, puis supprimée dès la fermeture de l'aperçu. Le dossier temporaire est aussi purgé au démarrage et à la fermeture de l'application.
- **Miniatures vidéo** : les miniatures fournies par le téléphone (WPD) sont affichées. Si le téléphone n'en fournit pas, un pictogramme vidéo sert de repli.
- **Tri par date** : « Plus récent » et « Plus ancien » utilisent la date de prise de vue, ou à défaut la date de création ou de modification.
- **Repères de doublons** : une petite carte mémoire verte signale un fichier déjà transféré ou déjà présent dans le dossier de destination. Avant une copie, vous choisissez d'ignorer les doublons ou de tout copier.
- **Journal d'activité** : chaque transfert, erreur et action importante est consigné dans le journal, sans messages répétitifs.
- **100 % local** : aucun serveur externe, aucune télémétrie. Les vérifications de mise à jour interrogent seulement GitHub Releases.

## Installation (Windows 10 et 11)

1. Ouvrez la page [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases).
2. Téléchargez l'installateur `SimpleTransfert_x.y.z_x64-setup.exe` (NSIS) ou le `.msi`.
3. Lancez-le et suivez les étapes.
4. Pour utiliser un téléphone, branchez-le en USB, déverrouillez-le et choisissez « Transfert de fichiers » (MTP).

## Compilation (Tauri v2)

Prérequis : Rust (rustup), Microsoft C++ Build Tools, WebView2 et le CLI Tauri (`cargo install tauri-cli --version "^2"`).

```
cargo tauri dev        # lancement en développement
cargo tauri build      # génération de l'exécutable et des installateurs
```

Le script `release.ps1` (ou `build-release.cmd`) met à jour la version et lance le build.

## Licence

SimpleTransfert est distribué sous licence **GNU General Public License v3.0** (GPL-3.0). Le texte complet est dans le fichier [LICENSE](LICENSE). Toute modification redistribuée doit rester sous GPL-3.0.

## Documentation

- [SECURITY.md](SECURITY.md) : signaler une faille de sécurité en privé.
- [CONTRIBUTING.md](CONTRIBUTING.md) : proposer une correction ou une *Pull Request*.

## Contact

motionskillagency@gmail.com
