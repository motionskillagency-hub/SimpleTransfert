// Panneau Destination : dossier PC, clé USB, disque ou SSD externe. Liste réelle via list_dir.
import { state, on, emit, invoke, $, el, icon, log, errText, humanSize, formatDate, toast } from './core.js';

let homePath = '';

export async function initLocal() {
  $('dest-up').addEventListener('click', goUp);
  $('dest-home').addEventListener('click', () => (homePath ? navigate(homePath) : toast('Dossier personnel introuvable.')));
  $('dest-refresh').addEventListener('click', () => navigate(state.dest, true));
  $('dest-drives').addEventListener('change', (e) => navigate(e.target.value));
  $('dest-browse').addEventListener('click', browse);
  $('dest-new').addEventListener('click', createFolder);
  on('dest-refresh', () => navigate(state.dest, true));
  setupDrop();

  try {
    homePath = await invoke('home_dir');
  } catch (e) {
    log(`Dossier personnel introuvable : ${errText(e)}`, 'error');
  }
  await loadDrives();
  // Aucune destination choisie au démarrage : le panneau reste vide tant que l'utilisateur n'a pas choisi.
  showIdle();
}

// Dossier actuellement affiché à droite (chaîne vide si aucun).
export function currentDestination() {
  return state.dest || '';
}

function showIdle() {
  state.dest = '';
  state.local.path = '';
  $('dest-path').textContent = 'Aucun dossier choisi';
  $('dest-path').title = '';
  $('dest-drives').value = '';
  $('dest-list').replaceChildren();
  $('dest-empty').textContent = 'Choisissez un disque, une clé USB ou un dossier pour l’afficher ici.';
  $('dest-empty').classList.remove('hidden');
  $('dest-open').disabled = true;
  emit('dest-ready', false);
}

// ---------- Supports (disques, clés USB, disques externes) ----------
async function loadDrives() {
  const select = $('dest-drives');
  try {
    const drives = await invoke('list_drives');
    select.replaceChildren(
      ...drives.map((d) => el('option', { value: d.path, text: d.label })),
    );
    select.disabled = drives.length === 0;
  } catch (e) {
    select.replaceChildren();
    log(`Supports indisponibles : ${errText(e)}`, 'error');
  }
}

function syncDriveSelect(path) {
  const select = $('dest-drives');
  const match = [...select.options].find((o) => path.toUpperCase().startsWith(o.value.toUpperCase()));
  if (match) select.value = match.value;
}

// ---------- Navigation ----------
export async function navigate(path, silent = false) {
  if (!path) return;
  let items;
  try {
    items = await invoke('list_dir', { path });
  } catch (e) {
    showEmpty('Ce dossier n’est pas accessible. Choisissez-en un autre.');
    $('dest-open').disabled = true;
    if (!silent) log(`Destination inaccessible : ${errText(e)}`, 'error');
    return;
  }
  state.local.path = path;
  state.dest = path;
  emit('dest-ready', true);
  $('dest-path').textContent = path;
  $('dest-path').title = path;
  $('dest-open').disabled = false;
  syncDriveSelect(path);
  renderList(items);
  // La destination a changé : les repères « déjà présent » sont recalculés pour ce dossier.
  emit('dest-changed', path);
  if (!silent) log(`Destination : ${path}`);
}

// Crée un nouveau dossier dans le dossier affiché, puis s'y rend.
async function createFolder() {
  const parent = state.local.path;
  if (!parent) {
    toast('Choisissez d’abord un disque ou un dossier.');
    return;
  }
  const name = window.prompt('Nom du nouveau dossier :', 'Nouveau dossier');
  if (!name || !name.trim()) return;
  try {
    const created = await invoke('create_folder', { parent, name });
    log(`Dossier créé : ${created}`, 'ok');
    navigate(created);
  } catch (e) {
    toast('Dossier non créé. Vérifiez le nom.');
    log(`Création de dossier impossible : ${errText(e)}`, 'error');
  }
}

function goUp() {
  const current = state.local.path;
  if (!current) return;
  const trimmed = current.replace(/[\\/]+$/, '');
  const cut = trimmed.lastIndexOf('\\');
  if (cut <= 2) {
    const root = /^[A-Za-z]:/.test(trimmed) ? trimmed.slice(0, 2) + '\\' : trimmed;
    navigate(root);
    return;
  }
  navigate(trimmed.slice(0, cut));
}

async function browse() {
  try {
    const dialog = window.__TAURI__ && window.__TAURI__.dialog;
    if (!dialog) throw new Error('sélecteur de dossier indisponible');
    const picked = await dialog.open({ directory: true, multiple: false, title: 'Choisir le dossier de destination' });
    if (typeof picked === 'string' && picked) navigate(picked);
  } catch (e) {
    log(`Choix du dossier impossible : ${errText(e)}`, 'error');
  }
}

// ---------- Affichage ----------
function showEmpty(text) {
  $('dest-list').replaceChildren();
  const box = $('dest-empty');
  box.textContent = text;
  box.classList.remove('hidden');
}

function renderList(items) {
  const list = $('dest-list');
  $('dest-empty').classList.add('hidden');
  if (!items.length) {
    list.replaceChildren();
    showEmpty('Dossier vide.');
    return;
  }
  list.replaceChildren(...items.map(makeRow));
}

function makeRow(item) {
  const row = el(
    'li',
    { class: item.is_dir ? 'row row-dir' : 'row', title: item.path },
    icon(item.is_dir ? 'folder' : 'file', 'row-icon'),
    el('span', { class: 'row-name', text: item.name }),
    el('span', { class: 'row-meta', text: item.is_dir ? '' : humanSize(item.size) }),
    el('span', { class: 'row-meta', text: item.modified ? formatDate(item.modified) : '' }),
  );
  if (item.is_dir) {
    row.tabIndex = 0;
    row.addEventListener('click', () => navigate(item.path));
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') navigate(item.path);
    });
  }
  return row;
}

// ---------- Dépôt depuis le téléphone (glisser-déposer vers la destination) ----------
function setupDrop() {
  const panel = $('dest-panel');
  panel.addEventListener('dragover', (e) => {
    if (!state.drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    panel.classList.add('drop-over');
  });
  panel.addEventListener('dragleave', (e) => {
    if (!panel.contains(e.relatedTarget)) panel.classList.remove('drop-over');
  });
  panel.addEventListener('drop', (e) => {
    e.preventDefault();
    panel.classList.remove('drop-over');
    const drag = state.drag;
    state.drag = null;
    if (drag && drag.source === 'phone' && drag.ids.length) {
      emit('transfer-dest', drag.ids);
    } else {
      toast('Glissez des éléments depuis le téléphone.');
    }
  });
}
