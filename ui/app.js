// Point d'entrée : thème, barre d'action, raccourcis, journal, paramètres, initialisation des panneaux.
import { state, on, emit, $, hydrateIcons, icon, toast, log, errText, invoke } from './core.js';
import {
  initPhone, selectedIds, setSelection, clearSelection, selectVisible, closePreview, goBack,
} from './phone.js';
import { initLocal, currentDestination, selectAllDest, destCopy, destCut } from './local.js';
import { copySelection, cutSelection, pasteToDest } from './transfer.js';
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
on('selection', (ids) => {
  const text = ids.length ? `${ids.length} sélectionné(s)` : '';
  $('phone-sel-count').textContent = text;
  $('phone-export').disabled = ids.length === 0;
  $('phone-delete').disabled = ids.length === 0;
  $('phone-delete').textContent = ids.length ? `Supprimer du téléphone (${ids.length})` : 'Supprimer du téléphone';
});

function initActions() {
  $('phone-back').addEventListener('click', goBack);
  $('phone-export').addEventListener('click', () => emit('transfer-dest', selectedIds()));
  $('phone-delete').addEventListener('click', () => emit('delete-phone', selectedIds()));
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
  initLocal();
  initPhone();
  $('preview-close').addEventListener('click', closePreview);
  $('preview').querySelector('.overlay-backdrop').addEventListener('click', closePreview);
  clearSelection(true);
  log('SimpleTransfert prêt.');
  checkUpdateAtStartup();
});
