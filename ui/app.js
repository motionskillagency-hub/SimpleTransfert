// Point d'entrée : thème, barre d'action, raccourcis, journal, paramètres, initialisation des panneaux.
import { state, on, emit, $, hydrateIcons, icon, toast, log, errText, invoke } from './core.js';
import {
  initPhone, selectedIds, setSelection, clearSelection, selectVisible, closePreview, goBack,
} from './phone.js';
import { initLocal, currentDestination } from './local.js';
import { copySelection, cutSelection, pasteToDest } from './transfer.js';
import { checkUpdateAtStartup } from './update.js';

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
  applyTheme(localStorage.getItem('st-theme') === 'dark');
  $('theme-btn').addEventListener('click', toggleTheme);
}

// ---------- Sélection : état des boutons du panneau téléphone ----------
on('selection', (ids) => {
  const text = ids.length ? `${ids.length} sélectionné(s)` : '';
  $('phone-sel-count').textContent = text;
  $('phone-export').disabled = ids.length === 0;
  $('phone-delete').disabled = ids.length === 0;
  $('cut-btn').disabled = ids.length === 0;
  $('copy-btn').disabled = ids.length === 0;
});

function initActions() {
  $('phone-back').addEventListener('click', goBack);
  $('phone-export').addEventListener('click', () => emit('transfer-dest', selectedIds()));
  $('phone-delete').addEventListener('click', () => emit('delete-phone', selectedIds()));
  $('cut-btn').addEventListener('click', () => cutSelection(selectedIds()));
  $('copy-btn').addEventListener('click', () => copySelection(selectedIds()));
  on('busy', (busy) => {
    document.body.classList.toggle('is-busy', busy);
  });
}

// ---------- Progression non bloquante ----------
on('progress', ({ label, done, total }) => {
  const box = $('progress');
  if (!label) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  $('progress-label').textContent = label;
  $('progress-bar').max = total;
  $('progress-bar').value = done;
});

// ---------- Raccourcis clavier ----------
function initKeys() {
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
        selectVisible();
      } else if (key === 'c') {
        copySelection(selectedIds());
      } else if (key === 'x') {
        cutSelection(selectedIds());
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
  initLocal();
  initPhone();
  $('preview-close').addEventListener('click', closePreview);
  $('preview').querySelector('.overlay-backdrop').addEventListener('click', closePreview);
  clearSelection(true);
  log('SimpleTransfert prêt.');
  checkUpdateAtStartup();
});
