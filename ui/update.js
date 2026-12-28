// Mise à jour : vérification silencieuse quelques secondes après l'ouverture, modale de proposition
// (Oui / Non / Plus tard) seulement si une version est disponible, et cloche de notifications.
import { $, invoke, errText, log } from './core.js';

const { listen } = window.__TAURI__ ? window.__TAURI__.event : { listen: null };

// Vérification au démarrage : non bloquante, 1,5 s après l'ouverture.
const CHECK_DELAY_MS = 1500;
const REPO_API = 'https://api.github.com/repos/motionskillagency-hub/SimpleTransfert/releases/latest';
const SKIP_KEY = 'st-update-skip';
const TRANSFER_BUSY_MSG = 'Un transfert est en cours : téléchargez la mise à jour après sa fin.';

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
    // Clic manuel : ici seulement, les erreurs sont affichées.
    const r = await findUpdate({ manual: true });
    if (r.upToDate) {
      latestInfo = null;
      $('uw-latest').textContent = `v${r.latest.version}`;
      $('uw-notes').textContent = 'Vous utilisez la dernière version publiée.';
      setUpdateWindowStatus('');
    } else {
      latestInfo = { version: r.latest.version, current: r.current, url: r.latest.url, notes: r.latest.notes };
      $('uw-latest').textContent = `v${r.latest.version}`;
      $('uw-notes').textContent = r.latest.notes ? String(r.latest.notes).slice(0, 600) : 'Aucune note de version.';
      $('uw-install').disabled = false;
      setUpdateWindowStatus('Une mise à jour est disponible.');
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
    // Même chemin que la modale de proposition : téléchargement par le navigateur, bloqué pendant un transfert.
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

// Télécharger : ouvre l'asset (.exe / .msi) ou la page de la release. Bloqué si un transfert est actif.
async function download() {
  if (!pendingInfo) return;
  if (document.body.classList.contains('is-busy')) {
    toast(TRANSFER_BUSY_MSG);
    log(TRANSFER_BUSY_MSG, 'error');
    return;
  }
  try {
    await openDownload(pendingInfo.url);
    log(`Téléchargement de la version ${pendingInfo.version} ouvert dans le navigateur.`);
    show(false);
  } catch (e) {
    log(`Ouverture du téléchargement impossible : ${errText(e)}`, 'error');
  }
}

function initProposalButtons() {
  listenProgress();
  $('update-yes').addEventListener('click', download);
  $('update-later').addEventListener('click', () => {
    show(false);
    log('Mise à jour reportée.');
  });
  $('update-skip').addEventListener('click', () => {
    if (pendingInfo) localStorage.setItem(SKIP_KEY, pendingInfo.version);
    show(false);
    log(`Version ${pendingInfo ? pendingInfo.version : ''} ignorée.`);
  });
}

// ---------- Vérification via l'API publique GitHub Releases (sans clé, sans latest.json) ----------
// Compare la version installée à tag_name. Renvoie null si rien de nouveau ou si la version est ignorée.
function parseVersion(v) {
  return String(v || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
}
function isNewer(remote, local) {
  const a = parseVersion(remote);
  const b = parseVersion(local);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

async function fetchLatestRelease() {
  const res = await fetch(REPO_API, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub répond ${res.status}`);
  const data = await res.json();
  const version = String(data.tag_name || '').replace(/^v/i, '');
  // Asset d'installation : .exe (NSIS) ou .msi, sinon la page de la release.
  const asset = (data.assets || []).find((a) => /\.(exe|msi)$/i.test(a.name || ''));
  return {
    version,
    notes: data.body || '',
    url: asset ? asset.browser_download_url : data.html_url,
    page: data.html_url,
  };
}

async function currentVersion() {
  const app = window.__TAURI__ && window.__TAURI__.app;
  if (app && app.getVersion) {
    try { return await app.getVersion(); } catch { /* repli ci-dessous */ }
  }
  return '0.0.0';
}

// Renvoie { version, notes, url, page, current } si une version plus récente est proposable, sinon null.
async function findUpdate({ manual }) {
  const current = await currentVersion();
  const latest = await fetchLatestRelease();
  if (!isNewer(latest.version, current)) return { upToDate: true, current, latest };
  if (!manual && localStorage.getItem(SKIP_KEY) === latest.version) return { skipped: true, current, latest };
  return { current, latest };
}

// Ouvre le fichier d'installation (ou la page de la release) dans le navigateur par défaut.
function openDownload(url) {
  const opener = window.__TAURI__ && window.__TAURI__.opener;
  if (opener && opener.openUrl) return opener.openUrl(url);
  window.open(url, '_blank', 'noopener');
  return Promise.resolve();
}

// Vérification silencieuse au démarrage : toute erreur est ignorée (hors ligne, API indisponible).
async function silentCheck() {
  try {
    const r = await findUpdate({ manual: false });
    if (r.upToDate || r.skipped) {
      log(r.upToDate ? 'Application à jour.' : `Version ${r.latest.version} ignorée.`);
      return;
    }
    const info = { version: r.latest.version, current: r.current, url: r.latest.url, notes: r.latest.notes };
    pendingInfo = info;
    addNotification('update', `Mise à jour ${info.version} disponible`, `Installée : ${info.current}. Cliquer pour la proposer.`);
    log(`Mise à jour disponible : ${info.version}.`);
    openProposal();
  } catch (e) {
    // Silence total : l'erreur n'apparaît que sur clic manuel dans la cloche.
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
