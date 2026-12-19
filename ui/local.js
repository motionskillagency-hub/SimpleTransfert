// Panneau Destination : dossier PC, clé USB, disque ou SSD externe. Liste réelle via list_dir.
// Sélection simple et multiple (clic, Ctrl, Maj, Ctrl+A), comme le panneau Téléphone.
import { state, on, emit, invoke, $, el, icon, log, errText, humanSize, formatDate, toast, askConfirm } from './core.js';
import { fileType } from './view.js';
import { loadLocalSupports, panels } from './panels.js';
import { showCtxMenu, initCtxMenu } from './ctxmenu.js';

let homePath = '';
let items = [];        // éléments affichés, dans l'ordre d'affichage
let rows = [];         // lignes DOM, même index que items
let sel = new Set();   // chemins sélectionnés
let anchor = -1;       // ligne d'ancrage pour la sélection avec Maj

export async function initLocal() {
  $('dest-up').addEventListener('click', goUp);
  $('dest-drives').addEventListener('change', (e) => navigate(e.target.value));
  $('dest-browse').addEventListener('click', browse);
  $('dest-new').addEventListener('click', createFolder);
  $('dest-select-all').addEventListener('click', selectAllDest);
  $('dest-select-none').addEventListener('click', selectNoneDest);
  $('dest-sort').value = sortMode;
  $('dest-sort').addEventListener('change', onSortChange);
  $('dest-delete').addEventListener('click', destDelete);
  $('dest-export').addEventListener('click', destToPhone);
  setupDrop();
  setupDestContextMenu();
  updateButtons();
  // Copie ou suppression (y compris depuis le téléphone) : la liste du dossier droit se recharge.
  on('dest-refresh', reloadDest);
  // Glisser-déposer depuis le panneau téléphone vers la destination : copie seulement (voir phone.js).
  on('transfer-phone', (paths) => sendToPhone(paths));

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
  clearItems();
  emit('dest-ready', false);
}

// ---------- Supports (disques, clés USB, disques externes) ----------
async function loadDrives() {
  const select = $('dest-drives');
  try {
    // Liste de supports partagée (registre commun) : aucun libellé figé.
    const drives = await loadLocalSupports();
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
  let list;
  try {
    list = await invoke('list_dir', { path });
  } catch (e) {
    showEmpty('Ce dossier n’est pas accessible. Choisissez-en un autre.');
    $('dest-open').disabled = true;
    if (!silent) log(`Destination inaccessible : ${errText(e)}`, 'error');
    return;
  }
  state.local.path = path;
  state.dest = path;
  panels.right.path = path;
  emit('dest-ready', true);
  $('dest-path').textContent = path;
  $('dest-path').title = path;
  $('dest-open').disabled = false;
  syncDriveSelect(path);
  renderList(list);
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

// ---------- Tri du panneau Destination (mémorisé) ----------
const SORT_KEY = 'st-sort-dest';
let sortMode = readSort();
let rawList = [];   // liste brute du dossier affiché (ordre d'origine)

function readSort() {
  try {
    return localStorage.getItem(SORT_KEY) || 'default';
  } catch (e) {
    return 'default';
  }
}

// Dossiers d'abord, puis le mode choisi. « Par défaut » garde l'ordre d'origine.
function sortList(list) {
  const byName = (a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' });
  const when = (x) => Number(x.modified) || 0;
  const order = new Map(list.map((x, i) => [x.path, i]));
  const cmp = {
    'name-asc': byName,
    'name-desc': (a, b) => byName(b, a),
    'date-desc': (a, b) => when(b) - when(a) || byName(a, b),
    'date-asc': (a, b) => when(a) - when(b) || byName(a, b),
    type: (a, b) => fileType(a.name, a.is_dir).localeCompare(fileType(b.name, b.is_dir), 'fr') || byName(a, b),
    size: (a, b) => (a.size || 0) - (b.size || 0) || byName(a, b),
  }[sortMode] || ((a, b) => order.get(a.path) - order.get(b.path));
  return [...list].sort((a, b) => (b.is_dir - a.is_dir) || cmp(a, b));
}

function onSortChange(e) {
  sortMode = e.target.value;
  try {
    localStorage.setItem(SORT_KEY, sortMode);
  } catch (err) {
    // Stockage indisponible : le tri reste actif pour la session.
  }
  if (rawList.length) renderList(rawList, true);
}

// ---------- Affichage ----------
function clearItems() {
  items = [];
  rows = [];
  sel = new Set();
  anchor = -1;
  updateButtons();
}

function showEmpty(text) {
  clearItems();
  $('dest-list').replaceChildren();
  const box = $('dest-empty');
  box.textContent = text;
  box.classList.remove('hidden');
}

function renderList(list, keepSelection = false) {
  const box = $('dest-list');
  $('dest-empty').classList.add('hidden');
  if (!list.length) {
    showEmpty('Dossier vide.');
    return;
  }
  // Un nouveau dossier repart sans sélection ; un simple changement de tri la conserve.
  if (!keepSelection) {
    sel = new Set();
    anchor = -1;
  }
  rawList = list;
  items = sortList(list);
  const head = el(
    'li',
    { class: 'dest-head', 'aria-hidden': 'true' },
    el('span', { text: '' }),
    el('span', { text: 'Nom' }),
    el('span', { text: 'Taille' }),
    el('span', { text: 'Date' }),
    el('span', { text: 'Type' }),
  );
  rows = items.map((item, index) => makeRow(item, index));
  box.replaceChildren(head, ...rows);
  refreshSelection();
}

function makeRow(item, index) {
  const row = el(
    'li',
    { class: item.is_dir ? 'row row-dir' : 'row', title: item.path },
    rowThumb(item),
    el('span', { class: 'row-name', text: item.name }),
    el('span', { class: 'row-meta', text: item.is_dir ? '' : humanSize(item.size) }),
    el('span', { class: 'row-meta', text: item.modified ? formatDate(item.modified) : '' }),
    el('span', { class: 'row-meta', text: fileType(item.name, item.is_dir) }),
  );
  row.tabIndex = 0;
  // Glisser-déposer PC -> téléphone : copie seulement, jamais de suppression côté PC.
  row.draggable = true;
  row.addEventListener('dragstart', (e) => startDestDrag(e, index));
  row.addEventListener('dragend', () => {
    state.drag = null;
  });
  // Un clic sélectionne ; un double-clic (ou Entrée) ouvre le dossier.
  row.addEventListener('click', (e) => clickRow(e, index));
  row.addEventListener('dblclick', () => {
    if (item.is_dir) navigate(item.path);
  });
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && item.is_dir) navigate(item.path);
  });
  return row;
}

// Recharge le dossier affiché sans perdre la sélection (éléments encore présents) ni le défilement.
export async function reloadDest() {
  const path = state.dest;
  if (!path) return;
  const body = $('dest-list').closest('.panel-body');
  const top = body ? body.scrollTop : 0;
  let list;
  try {
    list = await invoke('list_dir', { path });
  } catch (e) {
    showEmpty('Ce dossier n’est pas accessible. Choisissez-en un autre.');
    return;
  }
  const present = new Set(list.map((i) => i.path));
  sel = new Set([...sel].filter((p) => present.has(p)));
  renderList(list, true);
  if (body) body.scrollTop = top;
}

// Miniature d'une image locale, en base64 via la commande local_thumb. Repli icône si absente ou en erreur.
function rowThumb(item) {
  if (item.is_dir) return icon('folder', 'row-icon');
  // Pas de filtre sur le nom : le backend identifie l'image d'après son en-tête (magic bytes).
  const box = el('span', { class: 'row-thumb' }, icon('image', 'row-icon'));
  invoke('local_thumb', { root: state.dest, path: item.path })
    .then((url) => {
      if (!url || !box.isConnected) return;
      const img = el('img', { src: url, alt: '', decoding: 'async' });
      img.addEventListener('error', () => img.replaceWith(icon('image', 'row-icon')));
      box.replaceChildren(img);
    })
    .catch((e) => {
      // Repli discret : l'icône reste affichée, le journal garde seulement la trace.
      log(`Miniature ignorée pour ${item.name} : ${errText(e)}`);
    });
  return box;
}

// ---------- Sélection ----------
function clickRow(e, index) {
  const path = items[index].path;
  if (e.ctrlKey || e.metaKey) {
    if (sel.has(path)) sel.delete(path);
    else sel.add(path);
    anchor = index;
  } else if (e.shiftKey && anchor >= 0) {
    const from = Math.min(anchor, index);
    const to = Math.max(anchor, index);
    sel = new Set(items.slice(from, to + 1).map((i) => i.path));
  } else {
    sel = new Set([path]);
    anchor = index;
  }
  refreshSelection();
}

export function selectAllDest() {
  if (!items.length) return;
  sel = new Set(items.map((i) => i.path));
  refreshSelection();
}

export function selectNoneDest() {
  sel = new Set();
  anchor = -1;
  refreshSelection();
}

// Met en surbrillance les lignes sélectionnées et met à jour les boutons.
function refreshSelection() {
  rows.forEach((row, i) => {
    const on = sel.has(items[i].path);
    row.classList.toggle('selected', on);
    row.setAttribute('aria-selected', String(on));
  });
  updateButtons();
}

function updateButtons() {
  const n = sel.size;
  $('dest-sel-count').textContent = n ? `${n} sélectionné(s)` : '';
  $('dest-delete').disabled = n === 0;
  $('dest-delete').textContent = n ? `Supprimer du PC (${n})` : 'Supprimer du PC';
  // Envoi vers le téléphone : disponible seulement si un téléphone est connecté et un dossier choisi.
  $('dest-export').disabled = n === 0 || !state.phone.device;
}

// Progression légère : journal au début et à la fin de chaque opération (pas de ligne par fichier).
function progress(label, done, total) {
  if (done === 0 || done === total) log(`${label} : ${done}/${total}`);
}

// ---------- Presse-papiers côté destination ----------
export function destCopy() {
  setClip(false);
}

export function destCut() {
  setClip(true);
}

function setClip(cut) {
  const paths = [...sel];
  if (!paths.length) return;
  state.clip = { rels: paths, cut, source: 'dest' };
  emit('clip', state.clip);
  const text = `${paths.length} élément(s) ${cut ? 'coupé(s)' : 'copié(s)'} depuis la destination.`;
  toast(text);
  log(text);
}

// ---------- Suppression côté destination (confirmation obligatoire) ----------
// Le backend refuse tout chemin hors du dossier de destination affiché.
async function destDelete() {
  const paths = [...sel];
  const root = state.dest;
  if (!paths.length || !root) return;
  const ok = await askConfirm(
    `Supprimer définitivement ${paths.length} élément(s) sur le PC ? Cette action est irréversible.`,
    'Supprimer',
    true,
  );
  if (!ok) return;
  let done = 0;
  let failed = 0;
  for (let i = 0; i < paths.length; i++) {
    progress('Suppression sur le PC', i, paths.length);
    try {
      await invoke('local_delete', { root, path: paths[i] });
      done++;
      log(`Supprimé du PC : ${paths[i]}`, 'ok');
    } catch (e) {
      failed++;
      log(`Suppression refusée ou impossible : ${errText(e)}`, 'error');
    }
  }
  progress('Suppression sur le PC', paths.length, paths.length);
  toast(failed ? `${done} supprimé(s), ${failed} refusé(s) ou en erreur.` : `${done} élément(s) supprimé(s).`);
  reloadDest();
}

// ---------- Envoi PC -> téléphone (dossier ouvert sur le téléphone) ----------
// Un appel backend par fichier : statut par élément (ok, ignoré, erreur) et progression.
async function destToPhone() {
  // iPhone/iPad : WPD en lecture seule, l'envoi échouerait sans message clair.
  if (state.phone.readOnly) {
    toast('iPhone en lecture seule : l’envoi vers l’appareil n’est pas possible.');
    log('Envoi refusé : iPhone/iPad en lecture seule (iOS).', 'error');
    return;
  }
  await sendToPhone([...sel]);
}

function startDestDrag(e, index) {
  const path = items[index].path;
  if (!sel.has(path)) {
    sel = new Set([path]);
    anchor = index;
    refreshSelection();
  }
  state.drag = { source: 'dest', ids: [...sel] };
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/plain', [...sel].join('\n'));
}

// Copie PC -> téléphone (bouton ou glisser-déposer) : un appel phone_send par fichier, sans suppression côté PC.
export async function sendToPhone(paths) {
  const device = state.phone.device;
  if (!paths || !paths.length) return;
  if (!device) {
    toast('Connectez un téléphone en mode « Transfert de fichiers ».');
    return;
  }
  const parentId = state.phone.currentId ?? '';
  if (!parentId || parentId === 'DEVICE') {
    toast('Ouvrez d’abord un dossier sur le téléphone avant d’envoyer des fichiers.');
    return;
  }
  const counts = { ok: 0, ignored: 0, error: 0 };
  for (let i = 0; i < paths.length; i++) {
    progress('Envoi vers le téléphone', i, paths.length);
    try {
      const status = await invoke('phone_send', { deviceId: device, parentId, source: paths[i] });
      if (status === 'ignoré') {
        counts.ignored++;
        log(`Ignoré (déjà présent sur le téléphone) : ${paths[i]}`);
      } else {
        counts.ok++;
        log(`Envoyé vers le téléphone : ${paths[i]}`, 'ok');
      }
    } catch (e) {
      counts.error++;
      log(`Envoi impossible : ${paths[i]} — ${errText(e)}`, 'error');
    }
  }
  progress('Envoi vers le téléphone', paths.length, paths.length);
  toast(`Envoi : ${counts.ok} envoyé(s), ${counts.ignored} ignoré(s), ${counts.error} en erreur.`);
  // Un fichier transféré : le dossier affiché sur le téléphone est relu pour le faire apparaître.
  if (counts.ok > 0) emit('phone-refresh', null);
}

// ---------- Clic droit sur la destination : Copier, Renommer, Supprimer (commandes existantes ou local_rename) ----------
function setupDestContextMenu() {
  initCtxMenu();
  $('dest-list').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    e.preventDefault();
    const index = rows.indexOf(row);
    if (index < 0) return;
    const path = items[index].path;
    if (!sel.has(path)) {
      sel = new Set([path]);
      anchor = index;
      refreshSelection();
    }
    const single = sel.size === 1 ? items[index] : null;
    const entries = [
      ['Copier vers le téléphone', () => destToPhone()],
      ['Supprimer du PC…', () => destDelete()],
    ];
    if (single) {
      entries.splice(1, 0, ['Renommer…', () => renameDest(single)]);
    }
    showCtxMenu(e.clientX, e.clientY, entries);
  });
}

// Renommage d'un élément de la destination (local_rename : collision et hors-dossier refusés côté backend).
async function renameDest(item) {
  const name = window.prompt('Nouveau nom :', item.name);
  if (!name || !name.trim() || name.trim() === item.name) return;
  try {
    await invoke('local_rename', { root: state.dest, path: item.path, newName: name.trim() });
    log(`Renommé sur le PC : ${item.name} → ${name.trim()}`, 'ok');
    toast(`Renommé : ${name.trim()}`);
    reloadDest();
  } catch (e) {
    toast('Renommage refusé. Voir le journal.');
    log(`Renommage impossible : ${errText(e)}`, 'error');
  }
}

// ---------- Dépôt depuis le téléphone (glisser-déposer vers la destination) ----------
function setupDrop() {
  const panel = $('dest-panel');
  // dragenter est requis pour que le dépôt soit accepté par la webview ; dragover règle l'effet « copie ».
  const accept = (e) => {
    if (!state.drag || state.drag.source !== 'phone') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    panel.classList.add('drop-over');
  };
  panel.addEventListener('dragenter', accept);
  panel.addEventListener('dragover', accept);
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
    } else if (!drag || drag.source !== 'dest') {
      toast('Glissez des éléments depuis le téléphone.');
    }
  });
}
