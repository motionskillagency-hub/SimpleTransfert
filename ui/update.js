// Mise à jour au démarrage : vérification GitHub Releases, choix Oui / Non / Plus tard, installation avec barre bleue.
import { $, invoke, on, emit, errText, log } from './core.js';

const { listen } = window.__TAURI__ ? window.__TAURI__.event : { listen: null };

function show(open) {
  $('update').classList.toggle('hidden', !open);
}

function setBusy(busy) {
  $('update-actions').classList.toggle('hidden', busy);
  $('update-progress').classList.toggle('hidden', !busy);
}

function setProgress(percent) {
  const fill = $('update-bar-fill');
  if (percent === null || percent === undefined) {
    fill.classList.add('indeterminate');
    fill.style.width = '';
    $('update-bar-label').textContent = 'Téléchargement en cours…';
    return;
  }
  fill.classList.remove('indeterminate');
  fill.style.width = `${Math.min(100, percent)}%`;
  $('update-bar-label').textContent = percent >= 100
    ? 'Installation terminée, redémarrage…'
    : `Téléchargement : ${percent} %`;
}

// Écoute la progression émise par le backend pendant install_update.
function listenProgress() {
  if (!listen) return;
  listen('update-progress', (event) => setProgress(event.payload));
}

async function install() {
  setBusy(true);
  setProgress(null);
  log('Mise à jour : téléchargement lancé.');
  try {
    await invoke('install_update');
  } catch (e) {
    setBusy(false);
    $('update-text').textContent = `La mise à jour a échoué : ${errText(e)}`;
    log(`Mise à jour échouée : ${errText(e)}`, 'error');
  }
}

// Vérifie au démarrage. Renvoie true si une mise à jour bloque l'application.
export async function checkUpdateAtStartup() {
  listenProgress();
  $('update-yes').addEventListener('click', install);
  $('update-no').addEventListener('click', () => {
    show(false);
    log('Mise à jour refusée pour cette session.');
  });
  $('update-later').addEventListener('click', () => {
    show(false);
    log('Mise à jour reportée au prochain lancement.');
  });
  try {
    const info = await invoke('check_update');
    if (!info) {
      log('Application à jour.');
      return;
    }
    $('update-text').textContent =
      `Version ${info.version} disponible (installée : ${info.current}). Voulez-vous l’installer maintenant ?`;
    setBusy(false);
    show(true);
    log(`Mise à jour disponible : ${info.version}.`);
  } catch (e) {
    // Pas de réseau, latest.json absent ou invalide, ou clé de signature absente :
    // l'application reste utilisable et aucune erreur n'est écrite au démarrage.
    console.info('Vérification des mises à jour ignorée :', errText(e));
  }
}
