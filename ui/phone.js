// Panneau Téléphone : détection (usb_status), navigation dossier par dossier (wpd_list),
// vignettes visibles uniquement (phone_thumb), aperçu à la demande, sélection solo et groupe,
// lasso, clic droit, glisser-déposer. Contrat : CONTRACT.md.
import {
  state, emit, invoke, $, el, icon, log, errText, humanSize, isVideo, toast,
} from './core.js';

const POLL_MS = 3000;
const THUMB_PARALLEL = 2;
const ROOT = '';                 // parent_id vide = racine de l'appareil

const tiles = new Map();         // id -> tuile HTML (dossier courant uniquement)
const itemsById = new Map();     // id -> élément WPD (dossier courant)
const queued = new Set();        // id dont la vignette est demandée
const thumbQueue = [];           // { id, device, gen }
const crumbs = [{ id: ROOT, name: 'Téléphone' }];   // fil d'Ariane
let thumbActive = 0;
let loadGen = 0;                 // incrémenté à chaque navigation ou débranchement
let usbBusy = false;
let observer = null;
let sortMode = 'default';        // mode de tri courant (menu « Trier »)
let lastClickId = null;          // pour distinguer simple clic et double-clic
let lastClickAt = 0;

const MESSAGES = {
  none: 'Branchez votre téléphone en USB, déverrouillez-le, puis choisissez « Transfert de fichiers ».',
  loading: 'Lecture du dossier…',
  empty: 'Ce dossier est vide.',
  error: 'Impossible de lire le téléphone. Vérifiez qu’il est déverrouillé et en mode « Transfert de fichiers ».',
};

// ---------- Initialisation ----------
export function initPhone() {
  state.phone.auto = false;
  $('phone-refresh').addEventListener('click', () => {
    if (state.phone.device) openFolder(currentId(), currentName(), false);
    else refreshUsb();
  });
  $('phone-select-all').addEventListener('click', () => setSelection(visibleIds(), true));
  $('phone-select-none').addEventListener('click', clearSelection);
  $('phone-sort').addEventListener('change', (e) => {
    sortMode = e.target.value;
    applySort();
  });
  observer = new IntersectionObserver(onIntersect, { root: $('phone-body'), rootMargin: '200px' });
  initLasso();
  initContextMenu();
  renderBreadcrumb();
  renderPhoneState('none');
  refreshUsb();
  setInterval(refreshUsb, POLL_MS);
}

// ---------- Détection USB (usb_status, toutes les 3 s, sans bloquer) ----------
async function refreshUsb() {
  if (usbBusy) return;
  usbBusy = true;
  try {
    const st = await invoke('usb_status');
    const device = st.connected ? st : null;
    renderBadge(device);
    const id = device ? device.device_id : null;
    if (id !== state.phone.device) {
      if (device) {
        log(`Téléphone branché : ${device.name}`, 'ok');
        openRoot(device.device_id);
      } else {
        log('Téléphone débranché.');
        clearPhone();
      }
    }
  } catch (e) {
    renderBadge(null, 'Détection indisponible');
    log(`Détection USB : ${errText(e)}`, 'error');
  } finally {
    usbBusy = false;
  }
}

function renderBadge(device, custom) {
  let cls = 'status-off';
  let text = 'Non connecté';
  if (custom) {
    text = custom;
  } else if (device) {
    cls = 'status-on';
    text = `Connecté · ${device.name || 'Téléphone'}`;
  }
  $('usb-status').className = `status-pill ${cls}`;
  $('usb-text').textContent = text;
}

// ---------- Navigation dossier par dossier ----------
function currentId() {
  return crumbs[crumbs.length - 1].id;
}

function currentName() {
  return crumbs[crumbs.length - 1].name;
}

function openRoot(device) {
  crumbs.length = 0;
  crumbs.push({ id: ROOT, name: 'Téléphone' });
  state.phone.device = device;
  openFolder(ROOT, 'Téléphone', true);
}

// Charge le contenu d'un seul dossier (un niveau), à la demande.
export async function openFolder(id, name, resetCrumbs) {
  const gen = ++loadGen;
  const device = state.phone.device;
  if (!device) return;
  if (resetCrumbs) {
    crumbs.length = 0;
    crumbs.push({ id: ROOT, name: 'Téléphone' });
  }
  resetView();
  renderBreadcrumb();
  renderPhoneState('loading');
  status(`Lecture de « ${name} »…`);
  try {
    const items = await invoke('wpd_list', { deviceId: device, parentId: id });
    if (gen !== loadGen) return;
    items.forEach(addPhoneItem);
    const count = items.length;
    if (!count) renderPhoneState('empty');
    status(`${count} élément(s) dans « ${name} ».`);
    log(`${count} élément(s) dans « ${name} ».`, 'ok');
  } catch (e) {
    if (gen !== loadGen) return;
    renderPhoneState('error', errText(e));
    status('Lecture du dossier impossible.');
    log(`Lecture du dossier « ${name} » impossible : ${errText(e)}`, 'error');
  }
}

// Ouvre un sous-dossier et l'ajoute au fil d'Ariane (double-clic, Entrée ou bouton).
function enterFolder(item) {
  crumbs.push({ id: item.id, name: item.name });
  renderBreadcrumb();
  openFolder(item.id, item.name, false);
}

// Remonte d'un niveau.
export function goBack() {
  if (crumbs.length <= 1) return;
  crumbs.pop();
  const parent = crumbs[crumbs.length - 1];
  renderBreadcrumb();
  openFolder(parent.id, parent.name, false);
}

function renderBreadcrumb() {
  const box = $('phone-crumbs');
  if (!box) return;
  const nodes = crumbs.map((c, i) => {
    const last = i === crumbs.length - 1;
    return el('button', {
      class: `crumb${last ? ' current' : ''}`,
      type: 'button',
      text: c.name,
      disabled: last,
      onclick: () => {
        if (last) return;
        crumbs.length = i + 1;
        renderBreadcrumb();
        openFolder(c.id, c.name, false);
      },
    });
  });
  box.replaceChildren(...nodes.flatMap((n, i) => (i ? [el('span', { class: 'crumb-sep', text: '›' }), n] : [n])));
  const back = $('phone-back');
  if (back) back.disabled = crumbs.length <= 1;
}

function resetView() {
  originalOrder = new Map();
  state.phone.items = [];
  state.phone.selected.clear();
  tiles.clear();
  itemsById.clear();
  queued.clear();
  thumbQueue.length = 0;
  $('phone-grid').replaceChildren();
  $('phone-count').textContent = '';
  emit('selection', []);
}

function clearPhone() {
  loadGen++;
  state.phone.device = null;
  crumbs.length = 0;
  crumbs.push({ id: ROOT, name: 'Téléphone' });
  resetView();
  renderBreadcrumb();
  renderPhoneState('none');
}

function renderPhoneState(kind, detail) {
  const box = $('phone-empty');
  const text = kind === 'error' && detail ? `${MESSAGES.error} (${detail})` : MESSAGES[kind] || '';
  box.replaceChildren(icon(kind === 'none' ? 'phone' : 'image'), el('p', { class: 'empty-text', text }));
  box.classList.remove('hidden');
  $('phone-grid').replaceChildren();
  $('phone-count').textContent = '';
}

// ---------- Ajout d'un élément du dossier courant ----------
function addPhoneItem(item) {
  if (itemsById.has(item.id)) return;
  state.phone.items.push(item);
  itemsById.set(item.id, item);
  const tile = makeTile(item);
  tiles.set(item.id, tile);
  $('phone-grid').append(tile);
  if (!item.is_dir && item.mime.startsWith('image/')) observer.observe(tile);
  $('phone-empty').classList.add('hidden');
  applySort();
  updateCount();
}

// ---------- Tri du dossier courant (ordre d'origine conservé pour « Par défaut ») ----------
let originalOrder = new Map();   // id -> rang d'arrivée dans le dossier

function applySort() {
  const items = state.phone.items;
  for (const item of items) {
    if (!originalOrder.has(item.id)) originalOrder.set(item.id, originalOrder.size);
  }
  const byName = (a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' });
  const extOf = (n) => (n.includes('.') ? n.split('.').pop().toLowerCase() : '');
  // Date absente : repli sur l'ordre d'origine, les éléments sans date sont placés en fin de liste.
  const timeOf = (a) => (a.modified ? Date.parse(a.modified) || 0 : null);
  const cmp = {
    default: (a, b) => originalOrder.get(a.id) - originalOrder.get(b.id),
    'name-asc': byName,
    'name-desc': (a, b) => byName(b, a),
    'date-desc': (a, b) => dateCmp(a, b, -1),
    'date-asc': (a, b) => dateCmp(a, b, 1),
    type: (a, b) => extOf(a.name).localeCompare(extOf(b.name)) || byName(a, b),
    size: (a, b) => (a.size || 0) - (b.size || 0) || byName(a, b),
  }[sortMode] || ((a, b) => originalOrder.get(a.id) - originalOrder.get(b.id));

  function dateCmp(a, b, dir) {
    const ta = timeOf(a);
    const tb = timeOf(b);
    if (ta === null && tb === null) return originalOrder.get(a.id) - originalOrder.get(b.id);
    if (ta === null) return 1;
    if (tb === null) return -1;
    return (ta - tb) * dir || byName(a, b);
  }

  // Les dossiers restent en tête, puis les fichiers, chacun trié selon le mode choisi.
  const sorted = [...items].sort((a, b) => (b.is_dir - a.is_dir) || cmp(a, b));
  const grid = $('phone-grid');
  for (const item of sorted) {
    const tile = tiles.get(item.id);
    if (tile) grid.append(tile);
  }
}

function makeTile(item) {
  const folder = item.is_dir;
  const video = isVideo(item.name);
  const thumb = folder ? icon('folder') : icon(video ? 'video' : (item.mime.startsWith('image/') ? 'image' : 'file'));
  const children = [el('div', { class: 'thumb' }, thumb)];
  if (!folder) {
    children.push(
      el(
        'button',
        {
          class: 'tile-eye',
          type: 'button',
          title: 'Aperçu',
          'aria-label': `Aperçu de ${item.name}`,
          onclick: (e) => {
            e.stopPropagation();
            openPreview(item);
          },
        },
        icon('eye'),
      ),
    );
  }
  children.push(
    el(
      'div',
      { class: 'tile-foot' },
      el('span', { class: 'tile-name', text: item.name }),
      el('span', { class: 'tile-size', text: folder ? 'Dossier' : humanSize(item.size) }),
    ),
  );
  const tile = el(
    'div',
    {
      class: `tile${folder ? ' is-folder' : ''}`,
      draggable: folder ? 'false' : 'true',
      role: 'checkbox',
      'aria-checked': 'false',
      tabindex: '0',
      title: folder ? `${item.name} (double-cliquer pour ouvrir)` : item.name,
    },
    ...children,
  );
  tile.dataset.id = item.id;

  // Clic : sélectionne (Ctrl / Maj pour la sélection multiple). Double-clic ou Entrée : ouvre le dossier.
  tile.addEventListener('click', (e) => onTileClick(e, item));
  tile.addEventListener('dblclick', (e) => {
    if (!folder) return;
    e.preventDefault();
    enterFolder(item);
  });
  tile.addEventListener('keydown', (e) => {
    if (e.target !== tile) return;
    if (e.key === 'Enter' && folder) {
      e.preventDefault();
      enterFolder(item);
    } else if (e.key === ' ') {
      e.preventDefault();
      toggleOne(item.id);
    }
  });
  tile.addEventListener('dragstart', (e) => startDrag(e, item.id));
  tile.addEventListener('dragend', () => {
    state.drag = null;
  });
  // Case à cocher discrète : sélectionne sans ouvrir ni changer la sélection des autres.
  const box = el('input', {
    class: 'tile-check',
    type: 'checkbox',
    'aria-label': `Sélectionner ${item.name}`,
    onclick: (e) => {
      e.stopPropagation();
      setSelection([item.id], e.target.checked);
    },
  });
  tile.prepend(box);
  return tile;
}

function onTileClick(e, item) {
  if (e.target.closest('.tile-eye')) return;
  const now = Date.now();
  // Deux clics rapides sur le même dossier : l'ouverture est gérée par dblclick.
  if (item.is_dir && lastClickId === item.id && now - lastClickAt < 400) {
    lastClickId = null;
    return;
  }
  lastClickId = item.id;
  lastClickAt = now;
  if (e.ctrlKey || e.metaKey) {
    toggleOne(item.id);
    return;
  }
  if (e.shiftKey && state.phone.anchor) {
    selectRange(state.phone.anchor, item.id);
    return;
  }
  state.phone.anchor = item.id;
  // Clic simple : sélection unique (fichiers et dossiers), sans entrer dans le dossier.
  clearSelection(true);
  setSelection([item.id], true);
}

function toggleOne(id) {
  state.phone.anchor = id;
  setSelection([id], !state.phone.selected.has(id));
}

function selectRange(fromId, toId) {
  const ids = visibleIds();
  const a = ids.indexOf(fromId);
  const b = ids.indexOf(toId);
  if (a < 0 || b < 0) return;
  const [start, end] = a < b ? [a, b] : [b, a];
  setSelection(ids.slice(start, end + 1), true);
}

function updateCount() {
  const n = state.phone.items.length;
  $('phone-count').textContent = n ? `${n} élément${n > 1 ? 's' : ''}` : '';
}

// Retire des éléments de la vue (après un déplacement ou une suppression).
export function removeItems(ids) {
  const gone = new Set(ids);
  state.phone.items = state.phone.items.filter((item) => !gone.has(item.id));
  for (const id of ids) {
    state.phone.selected.delete(id);
    itemsById.delete(id);
    const tile = tiles.get(id);
    if (tile) {
      observer.unobserve(tile);
      tile.remove();
    }
    tiles.delete(id);
  }
  emit('selection', selectedIds());
  updateCount();
  if (!state.phone.items.length) renderPhoneState('empty');
}

// ---------- Vignettes : visibles uniquement, 2 à la fois, mises en cache ----------
function onIntersect(entries) {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    enqueueThumb(entry.target.dataset.id);
  }
}

function enqueueThumb(id) {
  const item = itemsById.get(id);
  if (!item || item.is_dir || !item.mime.startsWith('image/')) return;
  if (state.phone.thumbs.has(id) || queued.has(id)) return;
  queued.add(id);
  thumbQueue.push({ id, device: state.phone.device, gen: loadGen });
  pumpThumbs();
}

function pumpThumbs() {
  while (thumbActive < THUMB_PARALLEL && thumbQueue.length) {
    const job = thumbQueue.shift();
    thumbActive++;
    loadThumb(job).finally(() => {
      thumbActive--;
      pumpThumbs();
    });
  }
}

// Si phone_thumb renvoie null ou échoue, l'icône image reste affichée, sans message bloquant.
async function loadThumb({ id, device, gen }) {
  try {
    const base64 = await invoke('phone_thumb', { deviceId: device, itemId: id });
    if (gen !== loadGen) return;
    if (base64 === null || base64 === undefined) return;
    const item = itemsById.get(id);
    const url = `data:${item ? item.mime : 'image/jpeg'};base64,${base64}`;
    state.phone.thumbs.set(id, url);
    paintThumb(id, url);
  } catch (e) {
    if (gen === loadGen) log(`Aperçu indisponible (${errText(e)})`, 'error');
  }
}

function paintThumb(id, url) {
  const tile = tiles.get(id);
  if (!tile) return;
  tile.querySelector('.thumb').replaceChildren(el('img', { src: url, alt: '', decoding: 'async' }));
}

// ---------- Aperçu grand format (chargé à la demande, au clic sur l'œil) ----------
async function openPreview(item) {
  const overlay = $('preview');
  const media = $('preview-media');
  const gen = loadGen;
  $('preview-name').textContent = item.name;
  media.replaceChildren(el('p', { class: 'muted', text: 'Préparation de l’aperçu…' }));
  overlay.classList.remove('hidden');
  if (isVideo(item.name) || !item.mime.startsWith('image/')) {
    media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu non disponible pour ce type de fichier. Copiez-le vers la destination pour l’ouvrir.' }));
    return;
  }
  try {
    const base64 = await invoke('phone_thumb', { deviceId: state.phone.device, itemId: item.id });
    if (gen !== loadGen || overlay.classList.contains('hidden')) return;
    if (base64 === null || base64 === undefined) {
      media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu indisponible pour ce fichier.' }));
      return;
    }
    media.replaceChildren(el('img', { src: `data:${item.mime};base64,${base64}`, alt: item.name }));
  } catch (e) {
    media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu indisponible pour ce fichier.' }));
    log(`Aperçu de ${item.name} : ${errText(e)}`, 'error');
  }
}

export function closePreview() {
  $('preview').classList.add('hidden');
  $('preview-media').replaceChildren();
}

// ---------- Sélection (fichiers et dossiers) ----------
export function selectedIds() {
  return [...state.phone.selected];
}

function visibleIds() {
  return state.phone.items
    .map((item) => item.id)
    .filter((id) => !tiles.get(id)?.hidden);
}

// Modifie la sélection. `silent` évite d'émettre l'événement (utilisé pour remettre à zéro avant un nouveau choix).
export function setSelection(ids, value, silent = false) {
  for (const id of ids) {
    const item = itemsById.get(id);
    if (!item) continue;
    if (value) state.phone.selected.add(id);
    else state.phone.selected.delete(id);
    const tile = tiles.get(id);
    if (tile) {
      tile.classList.toggle('selected', value);
      tile.setAttribute('aria-checked', String(value));
      const box = tile.querySelector('.tile-check');
      if (box) box.checked = value;
    }
  }
  if (!silent) emit('selection', selectedIds());
}

export function clearSelection(silent = false) {
  setSelection(selectedIds(), false, silent);
}

export function selectVisible() {
  setSelection(visibleIds(), true);
}

// ---------- Lasso : sélection par glissement sur la grille (sans transfert) ----------
function initLasso() {
  const body = $('phone-body');
  const box = el('div', { class: 'lasso hidden' });
  body.append(box);
  let start = null;
  let additive = false;

  body.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.tile, .tile-eye, .tile-check')) return;
    const rect = body.getBoundingClientRect();
    start = { x: e.clientX - rect.left + body.scrollLeft, y: e.clientY - rect.top + body.scrollTop };
    additive = e.ctrlKey || e.metaKey;
    if (!additive) clearSelection();
    box.classList.remove('hidden');
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (!start) return;
    const rect = body.getBoundingClientRect();
    const x = e.clientX - rect.left + body.scrollLeft;
    const y = e.clientY - rect.top + body.scrollTop;
    const left = Math.min(start.x, x);
    const top = Math.min(start.y, y);
    Object.assign(box.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${Math.abs(x - start.x)}px`,
      height: `${Math.abs(y - start.y)}px`,
    });
    const selRect = box.getBoundingClientRect();
    for (const [id, tile] of tiles) {
      if (tile.hidden) continue;
      const r = tile.getBoundingClientRect();
      const hit = r.left < selRect.right && r.right > selRect.left && r.top < selRect.bottom && r.bottom > selRect.top;
      if (hit) setSelection([id], true, true);
    }
    emit('selection', selectedIds());
  });

  window.addEventListener('mouseup', () => {
    if (!start) return;
    start = null;
    box.classList.add('hidden');
    emit('selection', selectedIds());
  });
}

// ---------- Clic droit : « Copier vers la destination » ----------
function initContextMenu() {
  const menu = $('ctx-menu');
  $('phone-grid').addEventListener('contextmenu', (e) => {
    const tile = e.target.closest('.tile');
    if (!tile) return;
    e.preventDefault();
    const id = tile.dataset.id;
    if (!state.phone.selected.has(id)) {
      clearSelection(true);
      setSelection([id], true);
    }
    if (!state.phone.selected.size) return;
    menu.style.left = `${e.clientX}px`;
    menu.style.top = `${e.clientY}px`;
    menu.classList.remove('hidden');
  });
  $('ctx-copy-dest').addEventListener('click', () => {
    menu.classList.add('hidden');
    emit('transfer-dest', selectedIds());
  });
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) menu.classList.add('hidden');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') menu.classList.add('hidden');
  });
}

// ---------- Recherche dans le dossier courant ----------
export function filterPhone(query) {
  const q = query.trim().toLowerCase();
  for (const item of state.phone.items) {
    const tile = tiles.get(item.id);
    if (tile) tile.hidden = Boolean(q) && !item.name.toLowerCase().includes(q);
  }
}

// ---------- Glisser-déposer vers la destination (fichiers et dossiers, sélection multiple) ----------
function startDrag(e, id) {
  if (!state.phone.selected.has(id)) {
    clearSelection(true);
    setSelection([id], true);
  }
  state.drag = { source: 'phone', ids: selectedIds() };
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/plain', state.drag.ids.join('\n'));
}

export function currentDevice() {
  return state.phone.device;
}

export function itemFor(id) {
  return itemsById.get(id) || null;
}

export function toastPhone(text) {
  toast(text);
}

function status(text) {
  emit('status', text);
}
