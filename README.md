# SimpleTransfert

SimpleTransfert est une application de bureau pour Windows qui copie photos, vidéos et documents entre votre téléphone Android et votre ordinateur, ou vers une clé USB, un disque ou un SSD externe.

**Télécharger :** [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases)

![Aperçu de SimpleTransfert](docs/capture-accueil.png)

## Fonctions principales

- **Navigation dossier par dossier** du téléphone, comme l'Explorateur Windows.
- **Aperçu vidéo** : clic sur l'œil pour lire la vidéo. Le fichier temporaire est supprimé dès la fermeture de l'aperçu, et le dossier temporaire est purgé au démarrage et à la fermeture de l'application.
- **Miniatures vidéo** fournies par le téléphone (WPD), avec un pictogramme de repli si aucune miniature n'est disponible.
- **Tri par date** : plus récent ou plus ancien, selon la date de prise de vue, de création ou de modification.
- **Repères de doublons** : une carte mémoire verte apparaît si le fichier a déjà été copié ou est présent dans la destination. Avant une copie, vous choisissez d'ignorer les doublons ou de tout copier.
- **Transfert** : sélection à l'unité ou en groupe, glisser-déposer, clic droit « Copier vers la destination », couper / coller, suppression avec confirmation.
- **Journal d'activité** pour suivre chaque opération.
- **100 % local** : aucun serveur externe, aucune télémétrie. Voir l'onglet Confidentialité dans Paramètres.

## Installation (Windows 10 / 11)

1. Téléchargez l'installateur (MSI ou NSIS) ou l'exécutable depuis la page [Releases](https://github.com/motionskillagency-hub/SimpleTransfert/releases).
2. Lancez-le et suivez les étapes.
3. Branchez votre téléphone en USB, déverrouillez-le et choisissez **« Transfert de fichiers »**.

## Compiler depuis les sources (Tauri v2)

Prérequis : Rust, le CLI Tauri v2 (`cargo install tauri-cli --version "^2"`) et les prérequis Tauri pour Windows (WebView2, Visual Studio C++ Build Tools).

```
cargo tauri dev     # essai
cargo tauri build   # exécutable et installateurs
```

## Licence

SimpleTransfert est distribué sous **GNU General Public License v3.0** (GPL-3.0). Le texte complet est dans le fichier `LICENSE`. Toute version modifiée et redistribuée doit rester sous GPL-3.0 et rester accessible en open-source.

## Sécurité et contribution

- Faille de sécurité : voir `SECURITY.md` (signalement privé, pas d'Issue publique).
- Contribuer : voir `CONTRIBUTING.md`.

## Contact

motionskillagency@gmail.com
