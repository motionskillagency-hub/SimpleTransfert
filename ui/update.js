// Mise à jour : vérification silencieuse quelques secondes après l'ouverture, modale de proposition
// (Oui / Non / Plus tard) seulement si une version est disponible, et cloche de notifications.
import { $, invoke, errText, log } from './core.js';

const { listen } = window.__TAURI__ ? window.__TAURI__.event : { listen: null };

// Délai avant la vérification silencieuse, pour ne pas gêner le premier affichage.
const CHECK_DELAY_MS = 5000;

// Notifications de mise à jour, en mémoire (perdues au redémarrage de l'application).
const notifications = [];
let pendingInfo = null; // version disponible, en attente de réponse de l'utilisateur
let installing = false; // garde anti-doublon pendant le téléchargement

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

// ---------- Cloche de notifications ----------
function addNotification(kind, title, text) {
  notifications.unshift({ kind, title, text, at: new Date() });
  while (notifications.length > 20) notifications.pop();
  renderBell();
}

function renderBell() {
  const count = notifications.length;
  // Pastille seulement quand une mise à jour est disponible (les erreurs ne la déclenchent pas).
  $('notif-badge').classList.toggle('hidden', !pendingInfo);
  $('notif-btn').setAttribute('aria-label', pendingInfo ? 'Mise à jour disponible' : 'Mises à jour et notifications');
  renderNotifMenu();
}

function renderNotifMenu() {
  const menu = $('notif-menu');
  menu.replaceChildren();
  if (!notifications.length) {
    const empty = document.createElement('p');
    empty.className = 'notif-empty';
    empty.textContent = 'Aucune notification.';
    menu.append(empty);
    return;
  }
  for (const n of notifications) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'notif-item';
    item.setAttribute('role', 'menuitem');
    const title = document.createElement('strong');
    title.textContent = n.title;
    const text = document.createElement('span');
    text.textContent = n.text;
    item.append(title, text);
    // Rouvre la fenêtre de proposition tant qu'une mise à jour attend une réponse.
    if (n.kind === 'update' && pendingInfo) {
      item.addEventListener('click', () => {
        toggleNotifMenu(false);
        openProposal();
      });
    }
    menu.append(item);
  }
}

function toggleNotifMenu(open) {
  $('notif-menu').classList.toggle('hidden', !open);
  $('notif-btn').setAttribute('aria-expanded', String(open));
}

function initBell() {
  // La cloche ouvre la fenêtre « Mises à jour » ; le menu de notifications reste accessible par le même bouton.
  $('notif-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (pendingInfo || notifications.length === 0) {
      openUpdateWindow();
      return;
    }
    toggleNotifMenu($('notif-menu').classList.contains('hidden'));
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.notif-wrap')) toggleNotifMenu(false);
  });
  renderBell();
}

// ---------- Fenêtre « Mises à jour » (ouverte par la cloche du rail) ----------
// Version installée et dernière version lues depuis le backend (check_update, source unique : tauri.conf.json
// et l'API GitHub Releases via l'updater). Hors ligne : la fenêtre l'indique sans bloquer l'application.
let latestInfo = null;

function setUpdateWindowStatus(text) {
  $('uw-status').textContent = text;
}

async function refreshUpdateWindow() {
  $('uw-check').disabled = true;
  $('uw-install').disabled = true;
  setUpdateWindowStatus('Vérification en cours…');
  try {
    const info = await invoke('check_update');
    latestInfo = info;
    if (info) {
      $('uw-latest').textContent = `v${info.version}`;
      $('uw-notes').textContent = info.notes ? String(info.notes).slice(0, 600) : 'Aucune note de version.';
      $('uw-install').disabled = installing;
      setUpdateWindowStatus('Une mise à jour est disponible.');
    } else {
      $('uw-latest').textContent = 'Aucune mise à jour';
      $('uw-notes').textContent = 'Vous utilisez la dernière version publiée.';
      setUpdateWindowStatus('');
    }
  } catch (e) {
    latestInfo = null;
    $('uw-latest').textContent = 'Indisponible';
    $('uw-notes').textContent = '';
    setUpdateWindowStatus(`Vérification impossible (hors ligne ou dépôt inaccessible) : ${errText(e)}`);
  } finally {
    $('uw-check').disabled = false;
  }
}

async function openUpdateWindow() {
  toggleNotifMenu(false);
  const app = window.__TAURI__ && window.__TAURI__.app;
  $('uw-current').textContent = 'Lecture…';
  if (app && app.getVersion) {
    try { $('uw-current').textContent = `v${await app.getVersion()}`; } catch { $('uw-current').textContent = 'inconnue'; }
  } else {
    $('uw-current').textContent = 'inconnue';
  }
  $('update-window').classList.remove('hidden');
  refreshUpdateWindow();
}

function initUpdateWindow() {
  $('uw-check').addEventListener('click', refreshUpdateWindow);
  $('uw-install').addEventListener('click', () => {
    if (!latestInfo) return;
    // Même chemin que la modale de proposition : téléchargement et installation via le plugin updater.
    $('update-window').classList.add('hidden');
    pendingInfo = latestInfo;
    openProposal();
  });
  $('update-window-close').addEventListener('click', () => $('update-window').classList.add('hidden'));
  $('update-window').querySelector('.overlay-backdrop').addEventListener('click', () => $('update-window').classList.add('hidden'));
}

// ---------- Modale de proposition ----------
function openProposal() {
  if (!pendingInfo || installing) return;
  $('update-text').textContent =
    `Version ${pendingInfo.version} disponible (installée : ${pendingInfo.current}). Voulez-vous l’installer maintenant ?`;
  setBusy(false);
  show(true);
}

async function install() {
  if (installing) return; // évite un second téléchargement en cas de double clic
  installing = true;
  setBusy(true);
  setProgress(null);
  log('Mise à jour : téléchargement lancé.');
  try {
    await invoke('install_update');
  } catch (e) {
    installing = false;
    setBusy(false);
    $('update-text').textContent = `La mise à jour a échoué : ${errText(e)}`;
    log(`Mise à jour échouée : ${errText(e)}`, 'error');
    addNotification('error', 'Mise à jour échouée', errText(e));
  }
}

function initProposalButtons() {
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
}

// Vérification silencieuse : aucune popup ni erreur visible en cas d'échec (réseau, manifeste absent, clé absente).
async function silentCheck() {
  try {
    const info = await invoke('check_update');
    if (!info) {
      log('Application à jour.');
      return;
    }
    pendingInfo = info;
    addNotification('update', `Mise à jour ${info.version} disponible`, `Installée : ${info.current}. Cliquer pour l’installer.`);
    log(`Mise à jour disponible : ${info.version}.`);
    openProposal();
  } catch (e) {
    // Rien d'affiché : l'application reste utilisable et le détail part dans la console.
    console.info('Vérification des mises à jour ignorée :', errText(e));
  }
}

// Point d'entrée appelé par app.js : la vérification part après un court délai.
export function checkUpdateAtStartup() {
  initProposalButtons();
  initBell();
  initUpdateWindow();
  setTimeout(silentCheck, CHECK_DELAY_MS);
}
