// Point d'entrée : thème, barre d'action, raccourcis, journal, paramètres, initialisation des panneaux.
import { state, on, emit, $, hydrateIcons, icon, toast, log, errText, invoke, setSelCount } from './core.js';
import {
  initPhone, selectedIds, setSelection, clearSelection, selectVisible, closePreview, goBack,
} from './phone.js';
import { initLocal, currentDestination, selectAllDest, destCopy, destCut } from './local.js';
import { copySelection, cutSelection, pasteToDest } from './transfer.js';
import { panels } from './panels.js';
import { progressStart, progressUpdate, progressDone, progressCancelReset } from './progress.js';
import { deleteLabel } from './core.js';
import { checkUpdateAtStartup } from './update.js';
import './view.js';

// ---------- Thème Jour / Nuit (mémorisé) ----------
function applyTheme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  const btn = $('theme-btn');
  btn.setAttribute('aria-pressed', String(dark));
  $('theme-icon').innerHTML = '';
  $('theme-icon').append(icon(dark ? 'sun' : 'moon').firstChild);
  $('theme-label').textContent = dark ? 'Mode Jour' : 'Mode Nuit';
}

function toggleTheme() {
  const next = !document.documentElement.classList.contains('dark');
  localStorage.setItem('st-theme', next ? 'dark' : 'light');
  applyTheme(next);
}

function initTheme() {
  // Clair par défaut : le mode nuit n'est activé que si l'utilisateur l'a choisi.
  applyTheme(localStorage.getItem('st-theme') === 'dark');
  $('theme-btn').addEventListener('click', toggleTheme);
}

// ---------- Sélection : état des boutons du panneau téléphone ----------
on('selection', (sel) => {
  // Forme commune : { side, count, ids }. Une sélection locale ne touche pas aux éléments WPD.
  const isLocal = sel && sel.side === 'local';
  const ids = Array.isArray(sel) ? sel : (sel && sel.ids) || [];
  const count = isLocal ? sel.count : ids.length;
  const one = !isLocal && ids.length === 1 ? state.phone.items.find((i) => i.id === ids[0]) : null;
  const oneLocalName = isLocal && count === 1 ? String(ids[0]).split(/[\\/]/).pop() : '';
  setSelCount($('phone-sel-count'), one ? one.name : oneLocalName, count);
  $('phone-export').disabled = count === 0;
  // Suppression et renommage WPD : désactivés en mode local, et en iOS (lecture seule).
  $('phone-delete').disabled = count === 0 || isLocal || state.phone.readOnly;
  $('phone-delete').textContent = deleteLabel(!isLocal && state.phone.device ? (state.phone.label || 'téléphone') : '', count);
  // Libellé du bouton : « Copier » par défaut, « Copier vers la destination » dès qu'un dossier de destination est choisi.
  $('phone-export').textContent = state.dest ? 'Copier vers la destination' : 'Copier';
});

function initActions() {
  $('phone-back').addEventListener('click', goBack);
  // Source disque (X:\) : la sélection est dans localSel, jamais dans les ids WPD.
  // Instantané au clic : la sélection disque est lue au moment de l'action, jamais depuis un état précédent.
  $('phone-export').addEventListener('click', () => {
    const left = panels.left && panels.left.support;
    const diskSource = Boolean(left && left.kind === 'local');
    // Source disque : lecture directe des tuiles cochées dans #phone-grid (data-path), pas de localSel.
    const ids = diskSource
      ? [...document.querySelectorAll('#phone-grid .tile.selected, #phone-grid .tile[aria-checked="true"]')]
        .map((t) => t.dataset.path)
        .filter(Boolean)
      : selectedIds();
    if (diskSource && !ids.length) {
      toast('Cochez au moins un fichier à gauche avant de copier.');
      return;
    }
    emit('transfer-dest', ids);
  });
  $('phone-delete').addEventListener('click', () => emit('delete-phone', selectedIds()));
  on('busy', (busy) => {
    document.body.classList.toggle('is-busy', busy);
  });
}

// ---------- Progression : une barre par panneau, indépendante ----------
const PANEL_BAR = { phone: 'phone-progress', dest: 'dest-progress' };
const PANEL_STATUS = { phone: 'phone-progress-status', dest: 'dest-progress-status' };

on('progress', ({ label, done, total, side }) => {
  const key = side === 'dest' ? 'dest' : 'phone';
  const bar = $(PANEL_BAR[key]);
  if (!label) return;
  // Une nouvelle opération annule la remise à zéro de la précédente.
  if (done === 0) progressStart(bar, label, $(PANEL_STATUS[key]));
  else progressUpdate(bar, label, total ? (done / total) * 100 : 0);
});

on('progress-end', ({ side, summary }) => {
  const key = side === 'dest' ? 'dest' : 'phone';
  progressDone($(PANEL_BAR[key]), 'Terminé', $(PANEL_STATUS[key]), summary);
});

// Clic sur une barre : remise à zéro immédiate.
for (const key of Object.keys(PANEL_BAR)) {
  $(PANEL_BAR[key]).addEventListener('click', () => progressCancelReset($(PANEL_BAR[key])));
}

// ---------- Raccourcis clavier ----------
// Panneau actif : Ctrl+A, C et X agissent sur le panneau où l'on a cliqué en dernier.
let activePanel = 'phone';

function initKeys() {
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('#dest-panel')) activePanel = 'dest';
    else if (e.target.closest('#phone-panel')) activePanel = 'phone';
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('preview').classList.contains('hidden')) closePreview();
      else if (!$('settings').classList.contains('hidden')) toggleSettings(false);
      else if (!$('logs-panel').classList.contains('hidden')) toggleLogs(false);
    }
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
    if (!typing && (e.ctrlKey || e.metaKey)) {
      const key = e.key.toLowerCase();
      if (key === 'a') {
        e.preventDefault();
        if (activePanel === 'dest') selectAllDest();
        else selectVisible();
      } else if (key === 'c') {
        if (activePanel === 'dest') destCopy();
        else copySelection(selectedIds());
      } else if (key === 'x') {
        if (activePanel === 'dest') destCut();
        else cutSelection(selectedIds());
      } else if (key === 'v') {
        pasteToDest();
      }
    }
  });
}

// ---------- Journal d'activité ----------
function renderLog(entry) {
  const list = $('logs-list');
  const li = document.createElement('li');
  li.className = `log-row log-${entry.level}`;
  const time = document.createElement('span');
  time.className = 'log-time';
  time.textContent = entry.time.toLocaleTimeString('fr-FR');
  const text = document.createElement('span');
  text.textContent = entry.text;
  li.append(time, text);
  list.prepend(li);
  while (list.children.length > 500) list.lastChild.remove();
}

function toggleLogs(open) {
  $('logs-panel').classList.toggle('hidden', !open);
}

function initLogs() {
  on('log', renderLog);
  $('logs-btn').addEventListener('click', () => toggleLogs(true));
  $('logs-close').addEventListener('click', () => toggleLogs(false));
  $('logs-panel').querySelector('.overlay-backdrop').addEventListener('click', () => toggleLogs(false));
  $('logs-clear').addEventListener('click', () => {
    state.logs.length = 0;
    $('logs-list').replaceChildren();
  });
}

// ---------- Paramètres (sous-onglets) ----------
function toggleSettings(open) {
  $('settings').classList.toggle('hidden', !open);
  $('settings-btn').setAttribute('aria-expanded', String(open));
}

function showSettingsPage(name) {
  document.querySelectorAll('.settings-tab').forEach((tab) => {
    const on = tab.dataset.tab === name;
    tab.classList.toggle('active', on);
    tab.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.settings-page').forEach((page) => {
    page.classList.toggle('hidden', page.dataset.page !== name);
  });
}

function initSettings() {
  $('settings-btn').addEventListener('click', () => toggleSettings(true));
  $('settings-close').addEventListener('click', () => toggleSettings(false));
  $('settings').querySelector('.overlay-backdrop').addEventListener('click', () => toggleSettings(false));
  document.querySelectorAll('.settings-tab').forEach((tab) => {
    tab.addEventListener('click', () => showSettingsPage(tab.dataset.tab));
  });
  $('settings-theme').addEventListener('click', toggleTheme);
  $('settings-logs').addEventListener('click', () => {
    toggleSettings(false);
    toggleLogs(true);
  });
}

// ---------- Exécution automatique Windows (réglage désactivé par défaut) ----------
function initAutoplay() {
  const toggle = $('autoplay-toggle');
  invoke('autoplay_status')
    .then((s) => { toggle.checked = s.enabled; })
    .catch((e) => log(`Exécution automatique : lecture impossible (${errText(e)})`, 'error'));
  toggle.addEventListener('change', async () => {
    try {
      const s = await invoke('autoplay_set', { enabled: toggle.checked });
      log(`Exécution automatique ${s.enabled ? 'désactivée pendant la session' : 'restaurée'}.`);
    } catch (e) {
      toggle.checked = !toggle.checked;
      log(`Exécution automatique : échec (${errText(e)})`, 'error');
    }
  });
  $('autoplay-restore').addEventListener('click', async () => {
    try {
      const text = await invoke('autoplay_restore');
      toggle.checked = false;
      log(text);
      toast(text);
    } catch (e) {
      log(`Restauration impossible : ${errText(e)}`, 'error');
    }
  });
}

// ---------- Version affichée : lue depuis la configuration Tauri (source unique : tauri.conf.json) ----------
function initVersion() {
  const app = window.__TAURI__ && window.__TAURI__.app;
  if (!app || !app.getVersion) {
    $('app-version').textContent = 'inconnue';
    return;
  }
  app.getVersion()
    .then((v) => { $('app-version').textContent = `v${v}`; })
    .catch(() => { $('app-version').textContent = 'inconnue'; });
}

// ---------- Ouvrir le dossier de destination dans l'Explorateur ----------
function initOpenDest() {
  $('dest-open').addEventListener('click', async () => {
    const path = currentDestination();
    if (!path) return;
    try {
      await invoke('open_in_explorer', { path });
      log(`Dossier ouvert dans l’Explorateur : ${path}`);
    } catch (e) {
      log(`Ouverture impossible : ${errText(e)}`, 'error');
    }
  });
}

// ---------- Messages courts et état ----------
on('toast', (text) => {
  const box = $('toast');
  box.textContent = text;
  box.classList.remove('hidden');
  clearTimeout(box._timer);
  box._timer = setTimeout(() => box.classList.add('hidden'), 3500);
});
on('status', (text) => {
  $('phone-status').textContent = text;
});

// ---------- Démarrage ----------
window.addEventListener('DOMContentLoaded', () => {
  hydrateIcons(document);
  initTheme();
  initKeys();
  initActions();
  initLogs();
  initSettings();
  initOpenDest();
  initAutoplay();
  initVersion();
  initLocal();
  initPhone();
  $('preview-close').addEventListener('click', closePreview);
  $('preview').querySelector('.overlay-backdrop').addEventListener('click', closePreview);
  clearSelection(true);
  log('SimpleTransfert prêt.');
  checkUpdateAtStartup();
});
