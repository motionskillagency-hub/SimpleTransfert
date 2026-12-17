# SimpleTransfert

SimpleTransfert est une application de bureau pour Windows qui copie des photos, vidéos et documents entre votre téléphone Android et votre ordinateur, ou vers une clé USB, un disque ou un SSD externe.

## Fonctions

- **Téléphone** : navigation dossier par dossier (comme l'Explorateur Windows), vignettes et aperçus à la demande.
- **Destination** : dossier de votre PC, clé USB, disque ou SSD externe, avec création de dossier.
- **Transfert** : sélection à l'unité ou en groupe, glisser-déposer, clic droit « Copier vers la destination », copier, couper / coller, suppression avec confirmation.
- **Journal d'activité** pour suivre chaque opération.

Le fonctionnement est entièrement local. Voir l'onglet Confidentialité dans Paramètres.

## Installation

1. Téléchargez l'installateur ou l'exécutable depuis la page *Releases* du dépôt.
2. Lancez-le sous Windows 10 ou 11.
3. Branchez votre téléphone en USB, déverrouillez-le et choisissez **« Transfert de fichiers »**.

## Compiler depuis les sources

Prérequis : Rust, le CLI Tauri v2 (`cargo install tauri-cli --version "^2"`) et les prérequis Tauri pour Windows.

```
cargo tauri dev     # essai
cargo tauri build   # exécutable et installateurs
```

## Captures d'écran

Emplacement prévu : `docs/capture-accueil.png` (non encore ajoutée).

## Licence

SimpleTransfert est distribué sous **GNU General Public License v3.0** (GPL-3.0). Le texte complet est dans le fichier `LICENSE`. Toute version modifiée et redistribuée doit rester sous GPL-3.0 et rester accessible en open-source.

## Contact

motionskillagency@gmail.com

Pour une faille de sécurité, voir `SECURITY.md`. Pour contribuer, voir `CONTRIBUTING.md`.
