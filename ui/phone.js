// Panneau Téléphone : détection (usb_status), navigation dossier par dossier (wpd_list),
// vignettes visibles uniquement (phone_thumb), aperçu à la demande, sélection solo et groupe,
// lasso, clic droit, glisser-déposer. Contrat : CONTRACT.md.
import {
  state, emit, on, invoke, $, el, icon, svg, log, errText, humanSize, isVideo, toast, convertSrc, locatif, phoneLabel,
} from './core.js';
import { checkItems, isMarked, clearMarks as clearMarksCache } from './marks.js';
import { fileType, fmtDate } from './view.js';
import { setWpdSupport, registry, panels, unifiedSupports, supportTitle } from './panels.js';
import { showCtxMenu, initCtxMenu } from './ctxmenu.js';
import { setEjectState, releaseMtp, ejectSupport } from './eject.js';
import { openLocalSource, localThumb, toggleLocal, localSel, emitSelection } from './source-local.js';

const POLL_MS = 3000;
// Lecteur système : le backend refuse de toute façon l'éjection de SystemDrive ; ici on évite seulement d'afficher le bouton pour lui.
const SYSTEM_LETTER = 'C';
function isSystemDrive(path) { return String(path).toUpperCase().startsWith(SYSTEM_LETTER + ':'); }
const THUMB_PARALLEL = 2;
const ROOT = '';                 // parent_id vide = racine de l'appareil
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|bmp|heic)$/i;
const DEFAULT_LABEL = 'Téléphone';
let rootLabel = DEFAULT_LABEL;   // libellé de la racine, selon l'appareil détecté
let readOnlyIos = false;         // iPhone/iPad (usb_status.apple) : WPD en lecture seule, pas d'envoi vers l'appareil
let lastDevice = null;           // dernier appareil WPD vu, pour la ligne d'état du panneau gauche

// Image reconnue par le type MIME, ou à défaut par l'extension (le téléphone peut donner un type générique).
function isImage(item) {
  // Repli sur l'extension du nom ou du chemin quand le type MIME est absent (entrées locales).
  if (item.mime && item.mime.startsWith('image/')) return true;
  return IMAGE_EXT_RE.test(item.name || '') || IMAGE_EXT_RE.test(item.path || '');
}

// Type MIME utilisable dans une URL de données : un type image, sinon jpeg (le contenu est une image).
function imgMime(item) {
  return item.mime.startsWith('image/') ? item.mime : 'image/jpeg';
}

const tiles = new Map();         // id -> tuile HTML (dossier courant uniquement)
const itemsById = new Map();     // id -> élément WPD (dossier courant)
const queued = new Set();        // id dont la vignette est demandée
const THUMB_CACHE_MAX = 200;     // nombre maximal de vignettes gardées en mémoire (le plus ancien sort)
const thumbCache = new Map();    // clé device|id|taille|date -> data: URL, réutilisé entre les dossiers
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
  none: 'Branchez votre câble USB à un téléphone iOS ou Android : sur iPhone/iPad, appuyez sur « Autoriser » ; sur Android, choisissez « Transfert de fichiers » ou « Android Auto ».',
  loading: 'Lecture du dossier…',
  empty: 'Ce dossier est vide.',
  error: 'Impossible de lire le téléphone. Vérifiez qu’il est déverrouillé et en mode « Transfert de fichiers ».',
};

// ---------- Initialisation ----------
export function initPhone() {
  state.phone.auto = false;
  // Changement de destination : les repères « déjà présent » du dossier téléphone affiché sont recalculés.
  on('dest-changed', () => {
    clearMarksCache();
    const shown = [...itemsById.values()];
    if (shown.length) checkItems(shown).then(() => shown.forEach(refreshMark));
  });
  // Après un envoi PC -> téléphone : le dossier affiché est relu (le fichier transféré apparaît).
  // En mode disque (panneau gauche local), ce rechargement ne doit pas vider la sélection disque.
  on('phone-refresh', () => {
    if (state.phone.device && !isLocalBrowseActive()) openFolder(currentId(), currentName(), false);
  });
  // Menu de support source : liste unifiée (volumes hors C: + téléphone). Ne change pas la copie ni #dest-drives.
  $('phone-drives').addEventListener('change', (e) => {
    const key = e.target.value;
    const support = unifiedSupports().find((s) => s.key === key) || null;
    panels.left.support = support;
    syncSourceEject();
    paintLeftStatus();
    showSupportRoot();
    emit('registry', registry);
  });
  on('registry', renderSourceSelect);
  $('phone-select-all').addEventListener('click', () => setSelection(visibleIds(), true));
  $('phone-select-none').addEventListener('click', clearSelection);
  // Éjecter (téléphone) : mode release_mtp, jamais eject_drive.
  $('phone-eject').addEventListener('click', () => {
    // Garde : aucune éjection ni libération de session pendant un transfert en cours.
    if (state.transferBusy) {
      toast('Un transfert est en cours : éjection impossible pour le moment.');
      log('Éjection refusée (côté téléphone) : un transfert est en cours.', 'error');
      return;
    }
    // Routage sur le support sélectionné dans panels.left.support (jamais un autre support).
    const sup = panels.left.support;
    if (!sup || sup.isSystem) return;
    if (sup.canEject) {
      ejectSupport($('phone-eject'), {
        path: sup.path,
        label: sup.label || 'le support',
        onDone: () => {
          panels.left.support = null;
          renderSourceSelect();
          syncSourceEject();
        },
      });
      return;
    }
    if (!state.phone.device) return;
    // Canal WPD sans lettre de lecteur : aucune éjection disque Windows n'est exécutée.
    const name = state.phone.label || 'le téléphone';
    log(`Aucune éjection disque Windows exécutée pour ${name} (appareil WPD sans lettre de lecteur) : libération de la session côté application uniquement.`);
    releaseMtp($('phone-eject'), {
      name,
      onRelease: () => {
        clearSelection();
        state.phone.currentId = null;
      },
    });
  });
  $('phone-sort').addEventListener('change', (e) => {
    sortMode = e.target.value;
    applySort();
  });
  observer = new IntersectionObserver(onIntersect, { root: $('phone-body'), rootMargin: '200px' });
  initLasso();
  initContextMenu();
  setupPhoneDrop();
  renderBreadcrumb();
  renderPhoneState('none');
  renderSourceSelect();
  refreshUsb();
  setInterval(refreshUsb, POLL_MS);
}

// Affiche la racine du support local choisi (volume X: ou C:) dans la grille gauche, en lecture.
// Un support WPD n'est pas géré ici : il reste sur la détection USB existante.
function showSupportRoot() {
  const s = panels.left.support;
  // Support WPD (téléphone) : vide la grille locale et ouvre la racine du téléphone,
  // exactement comme au premier branchement (openRoot -> openFolder(ROOT)).
  if (s && s.kind === 'wpd') {
    // Quitte le mode disque : la sélection disque n'appartient plus au panneau gauche.
    localSel.clear();
    const device = state.phone.device;
    if (!device) return;
    resetView();
    openRoot(device);
    return;
  }
  if (!s || s.kind !== 'local') return;
  if (!isLocalBrowseActive()) return;
  const root = s.root || s.path;
  // Efface la vue précédente (dossier WPD ou autre disque) avant de charger le nouveau support.
  localSel.clear();
  resetView();
  crumbs.length = 0;
  crumbs.push({ id: root, name: s.label || root });
  openFolder(root, s.label || root, true);
}

// Remplit le menu de support source (#phone-drives) avec la liste unifiée, et garde la sélection courante.
function renderSourceSelect() {
  const sel = $('phone-drives');
  if (!sel) return;
  const supports = unifiedSupports();
  const current = panels.left.support ? panels.left.support.key : '';
  sel.replaceChildren(...supports.map((s) => el('option', { value: s.key, text: s.label })));
  if (!supports.length) {
    sel.replaceChildren(el('option', { value: '', text: 'Aucun support' }));
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  // Support retenu : le choix courant s'il existe encore, sinon le téléphone, sinon le premier volume hors système.
  const pick = supports.find((s) => s.key === current) || supports.find((s) => s.kind === 'wpd') || supports.find((s) => !s.isSystem) || supports[0];
  panels.left.support = pick;
  sel.value = pick.key;
}

// Bouton Éjecter du panneau gauche : suit le support réellement sélectionné dans panels.left.support.
// Volume X: hors système -> ejectSupport (même flux que le panneau droit) ; WPD -> releaseMtp ; C: -> bloqué.
function syncSourceEject() {
  const btn = $('phone-eject');
  const sup = panels.left.support;
  $('phone-title').textContent = supportTitle(sup);
  if (!sup) {
    setEjectState(btn, 'off', 'Aucun support sélectionné');
    btn.disabled = true;
    return;
  }
  if (sup.isSystem) {
    setEjectState(btn, 'off', `${sup.label} : lecteur système, éjection impossible`);
    btn.disabled = true;
    return;
  }
  if (sup.canEject) {
    setEjectState(btn, 'ready', `Éjecter ${sup.label} (${sup.path.slice(0, 2)})`);
    btn.disabled = false;
    return;
  }
  // WPD sans lettre : aucune éjection Windows, la session est seulement libérée côté application.
  setEjectState(btn, 'off', `${sup.label} : aucune éjection Windows nécessaire`);
  btn.disabled = false;
}

// ---------- Détection USB (usb_status, toutes les 3 s, sans bloquer) ----------
async function refreshUsb() {
  if (usbBusy) return;
  usbBusy = true;
  try {
    const st = await invoke('usb_status');
    const device = st.connected ? st : null;
    setWpdSupport(device);
    renderBadge(device);
    applyPanelHeader(device);
    const id = device ? device.device_id : null;
    if (id !== state.phone.device) {
      if (device) {
        // usb_status ne voit que les appareils WPD (MTP/PTP) : jamais un volume avec lettre.
        log(`Appareil portable (WPD) branché : ${device.name}`, 'ok');
        openRoot(device.device_id);
      } else {
        log('Appareil portable (WPD) débranché.');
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

// ---------- Libellé et icône du panneau selon le nom de l'appareil WPD ----------
function deviceKind(name = '') {
  if (/ssd|disque|disk|hdd|extreme/i.test(name)) return { label: 'SSD externe', icon: 'drive' };
  if (/usb|clé|cle|flash|stick/i.test(name)) return { label: 'Clé USB', icon: 'drive' };
  if (/\bsd\b|carte|card/i.test(name)) return { label: 'Carte SD', icon: 'memory' };
  return { label: DEFAULT_LABEL, icon: 'phone' };
}

function applyPanelHeader(device) {
  const kind = device ? deviceKind(device.name) : { label: DEFAULT_LABEL, icon: 'phone' };
  rootLabel = kind.label;
  readOnlyIos = Boolean(device && device.apple);
  // Exposé à local.js (bouton « Copier vers le téléphone ») : même garde lecture seule iOS.
  state.phone.readOnly = readOnlyIos;
  // Nom court du support, réutilisé dans les libellés des boutons (« Copier vers le téléphone », « Supprimer du téléphone »).
  state.phone.label = kind.label.toLowerCase() === 'téléphone' ? 'téléphone' : kind.label;
  // Bouton Supprimer du panneau gauche : désactivé en iOS (lecture seule), avec avertissement dans l'en-tête.
  $('phone-delete').disabled = readOnlyIos || state.phone.selected.size === 0;
  // Éjecter : vert quand un téléphone est prêt. Un téléphone MTP/WPD n'est pas un volume éjectable ;
  // le bouton reste donc gris (désactivé) avec une explication dans l'infobulle.
  // Infobulle avec le nom réel de l'appareil (un téléphone ne s'éjecte pas logiciellement).
  // Mode MTP (release_mtp) : bouton vert quand un téléphone est connecté, jamais de eject_drive.
  // Appareil WPD/MTP sans lettre de lecteur : aucune éjection Windows n'est nécessaire, bouton désactivé.
  const ejectTitle = device
    ? `${device.name || 'Téléphone'} : aucune éjection Windows nécessaire`
    : 'Aucun téléphone connecté';
  setEjectState($('phone-eject'), 'off', ejectTitle);
  syncSourceEject();
  lastDevice = device;
  paintLeftStatus();
  const box = document.querySelector('#phone-panel .panel-icon');
  if (box) box.innerHTML = svg(kind.icon);
}

// Ligne d'état du panneau gauche : nom de l'appareil, ou message explicite quand le support choisi est le PC (C:).
function paintLeftStatus() {
  const statusEl = $('phone-status');
  const sup = panels.left.support;
  if (sup && sup.isSystem) {
    statusEl.textContent = 'PC portable (C:) : lecture seule. Copie et suppression depuis ce lecteur sont refusées.';
    return;
  }
  if (!lastDevice) {
    statusEl.textContent = '';
    return;
  }
  const nodes = [document.createTextNode(lastDevice.name || '')];
  if (readOnlyIos) {
    // Indicateur discret : iOS n'accepte pas l'écriture WPD (copie PC -> appareil refusée).
    nodes.push(el('span', {
      class: 'ios-readonly',
      title: 'iOS expose le téléphone en lecture seule : la copie depuis l’iPhone fonctionne, l’envoi vers l’iPhone non.',
      text: ' · Lecture seule iOS',
    }));
  }
  statusEl.replaceChildren(...nodes);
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
  crumbs.push({ id: ROOT, name: rootLabel });
  state.phone.device = device;
  openFolder(ROOT, rootLabel, true);
}

// Mode local : le panneau gauche affiche un volume X:\ (hors C:), pas un appareil WPD.
export function isLocalSourceActive() {
  const s = panels.left && panels.left.support;
  return Boolean(s && s.kind === 'local' && s.canEject && !isSystemDrive(s.path || s.root || ''));
}

// Navigation locale en lecture : volume X:\ hors C:, ou C:\ (lecture seule ; copie et suppression refusées ailleurs).
function isLocalBrowseActive() {
  const s = panels.left && panels.left.support;
  return Boolean(s && s.kind === 'local' && (s.canEject || isSystemDrive(s.path || s.root || '')));
}

// Charge le contenu d'un seul dossier (un niveau), à la demande.
export async function openFolder(id, name, resetCrumbs) {
  if (isLocalBrowseActive()) {
    // Navigation locale via source-local.js (list_dir), sans wpd_list ni crumbs WPD.
    const s = panels.left.support;
    const target = id && id !== ROOT ? id : (s.path || s.root);
    const res = await openLocalSource(s.root || s.path, target);
    if (!res.ok) {
      renderPhoneState('error', res.error);
      return;
    }
    if (!res.entries.length) {
      renderPhoneState('empty');
      return;
    }
    renderLocalEntries(s.root || s.path, res.entries);
    return;
  }
  const gen = ++loadGen;
  const device = state.phone.device;
  if (!device) return;
  // Tant que la liste n'est pas reçue, aucun envoi ne doit viser un dossier incertain.
  state.phone.currentId = null;
  if (resetCrumbs) {
    crumbs.length = 0;
    crumbs.push({ id: ROOT, name: rootLabel });
  }
  resetView();
  renderBreadcrumb();
  renderPhoneState('loading');
  status(`Lecture de « ${name} »…`);
  try {
    const items = await invoke('wpd_list', { deviceId: device, parentId: id });
    if (gen !== loadGen) return;
    state.phone.currentId = id;
    items.forEach(addPhoneItem);
    // Repères doublon : vérifiés pour le dossier affiché, sans bloquer l'affichage.
    checkItems(items).then(() => {
      if (gen === loadGen) items.forEach(refreshMark);
    });
    const count = items.length;
    if (!count) renderPhoneState('empty');
    status(`${count} élément(s) dans « ${name} ».`);
    log(`${count} élément(s) dans « ${name} ».`, 'ok');
  } catch (e) {
    if (gen !== loadGen) return;
    state.phone.currentId = null;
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
  // Les tuiles de l'ancien dossier ne sont plus observées ; le cache de vignettes est conservé.
  observer.disconnect();
  $('phone-grid').replaceChildren();
  $('phone-count').textContent = '';
  // Émet la sélection du panneau réellement affiché : un disque ne doit pas être remis à zéro par une vue WPD vide.
  if (isLocalBrowseActive()) emitSelection();
  else emit('selection', []);
}

function clearPhone() {
  loadGen++;
  state.phone.device = null;
  state.phone.currentId = null;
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
  if (!item.is_dir && isImage(item)) {
    // Vignette déjà connue : affichée tout de suite, aucun appel phone_thumb.
    const cached = thumbCache.get(thumbKey(item));
    if (cached) paintThumb(item.id, cached);
    else observer.observe(tile);
  }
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
  // Timestamp numérique (ms epoch) fourni par le backend : jamais de tri sur une chaîne formatée.
  // Date absente : les éléments sans date sont placés en fin de liste.
  const timeOf = (a) => (typeof a.date === 'number' && Number.isFinite(a.date) ? a.date : null);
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
  const thumb = folder ? icon('folder') : icon(video ? 'video' : (isImage(item) ? 'image' : 'file'));
  const children = [el('div', { class: 'thumb' }, thumb)];
  if (!folder) {
    children.push(
      el('span', {
        class: 'tile-mark hidden',
        title: 'Déjà transféré ou présent dans la destination',
        'aria-label': 'Déjà transféré ou présent dans la destination',
        'data-mark': item.id,
      }, icon('memory')),
    );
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
      el('span', { class: 'tile-name', title: item.name, text: item.name }),
      el('span', { class: 'tile-size', 'data-type': fileType(item.name, folder), text: folder ? 'Dossier' : humanSize(item.size) }),
      el('span', { class: 'tile-col', text: fileType(item.name, folder) }),
      el('span', { class: 'tile-col', text: fmtDate(item.date) }),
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
  // Tuile locale : chemin réel posé sur la tuile, lu au clic « Copier » (source de vérité = le DOM).
  if (item.local) tile.dataset.path = item.path;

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
  // Tuile locale (volume X:\) : sélection propre à la source locale, sans passer par la sélection WPD.
  if (item.local) {
    if (item.is_dir) return; // dossiers locaux : ouverture par double-clic uniquement
    toggleLocal(item.path);
    const tile = tiles.get(item.id);
    if (tile) {
      const on = localSel.has(item.path);
      tile.classList.toggle('selected', on);
      tile.setAttribute('aria-checked', String(on));
      const cb = tile.querySelector('.tile-check');
      if (cb) cb.checked = on;
    }
    return;
  }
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

// Affiche ou masque l'icône carte mémoire verte d'un élément (aucune icône si jamais transféré).
export function refreshMark(item) {
  const tile = tiles.get(item.id);
  const mark = tile && tile.querySelector('.tile-mark');
  if (mark) mark.classList.toggle('hidden', !isMarked(item.id));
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

// Clé de cache : appareil, identifiant WPD, taille et date (une modification du fichier invalide la vignette).
function thumbKey(item) {
  return `${state.phone.device}|${item.id}|${item.size}|${item.date}`;
}

function cacheThumb(key, url) {
  if (thumbCache.has(key)) thumbCache.delete(key);
  thumbCache.set(key, url);
  while (thumbCache.size > THUMB_CACHE_MAX) {
    thumbCache.delete(thumbCache.keys().next().value);
  }
}

function enqueueThumb(id) {
  const item = itemsById.get(id);
  if (!item || item.is_dir) return;
  if (!isImage(item) && !item.mime.startsWith('video/')) return;
  const key = thumbKey(item);
  const cached = thumbCache.get(key);
  if (cached) {
    paintThumb(id, cached);
    return;
  }
  if (queued.has(id) || failedThumbs.has(id)) return;
  queued.add(id);
  thumbQueue.push({ id, key, device: state.phone.device, gen: loadGen });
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
async function loadThumb({ id, key, device, gen }) {
  try {
    const base64 = await invoke('phone_thumb', { deviceId: device, itemId: id });
    if (gen !== loadGen) return;
    if (base64 === null || base64 === undefined) {
      if (itemsById.get(id)?.mime.startsWith('video/')) paintVideoFallback(id);
      return;
    }
    const item = itemsById.get(id);
    const url = `data:${item ? imgMime(item) : 'image/jpeg'};base64,${base64}`;
    cacheThumb(key, url);
    paintThumb(id, url);
  } catch (e) {
    if (gen !== loadGen) return;
    if (itemsById.get(id)?.mime.startsWith('video/')) paintVideoFallback(id);
    noteThumbFailure(id, errText(e));
  }
}

// Journal des aperçus : les échecs identiques sont regroupés (un seul message par cause, compté)
// au lieu d'une ligne par fichier. La vignette reste l'icône de repli.
// Mémoire de session : un élément en échec n'est plus redemandé au téléphone.
const failedThumbs = new Set();    // id en échec pour la session courante
const loggedCauses = new Set();    // une seule ligne de journal par cause
function noteThumbFailure(id, cause) {
  failedThumbs.add(id);
  const key = cause.replace(/\(.*$/, '').trim() || 'erreur inconnue';
  if (!loggedCauses.has(key)) {
    loggedCauses.add(key);
    log(`Aperçus indisponibles (${key}) : icône de repli affichée, les autres occurrences ne sont pas journalisées.`, 'error');
  }
}

function paintThumb(id, url) {
  const tile = tiles.get(id);
  if (!tile) return;
  tile.querySelector('.thumb').replaceChildren(el('img', { src: url, alt: '', decoding: 'async' }));
}

// Repli visuel d'une vidéo sans vignette : pictogramme vidéo propre, sans message ni journal.
function paintVideoFallback(id) {
  const tile = tiles.get(id);
  if (!tile) return;
  const thumb = tile.querySelector('.thumb');
  if (!thumb || thumb.querySelector('img')) return;
  thumb.replaceChildren(icon('video'));
  thumb.classList.add('is-video-fallback');
}

// ---------- Aperçu grand format (chargé à la demande, au clic sur l'œil) ----------
// Fichier vidéo temporaire en cours de lecture (supprimé à la fermeture ou au changement).
let previewVideoPath = null;

async function releasePreviewVideo() {
  const path = previewVideoPath;
  previewVideoPath = null;
  if (!path) return;
  try {
    await invoke('preview_video_release', { path });
  } catch (e) {
    // Ne bloque rien : la purge au démarrage et à la fermeture s'en charge.
  }
}

async function openPreview(item) {
  const overlay = $('preview');
  const media = $('preview-media');
  const gen = loadGen;
  $('preview-name').textContent = item.name;
  media.replaceChildren(el('p', { class: 'muted', text: 'Préparation de l’aperçu…' }));
  overlay.classList.remove('hidden');
  await releasePreviewVideo();
  // Mode local : aperçu par convertSrc, sans phone_thumb ni preview_video_prepare.
  if (item.local) {
    if (!isImage(item) && !isVideo(item.name)) {
      media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu indisponible pour ce type de fichier.' }));
      return;
    }
    if (isVideo(item.name)) {
      const src = convertSrc(item.path);
      media.replaceChildren(el('video', { src, controls: 'true', preload: 'metadata' }));
      return;
    }
    // Image locale : même méthode que les miniatures (base64 via local_thumb, racine = volume).
    // Évite le protocole d'assets (asset.localhost), que la webview peut bloquer sur D:.
    const root = (item.path.match(/^[A-Za-z]:\\/) || [''])[0] || item.path;
    const dataUrl = await invoke('local_thumb', { root, path: item.path }).catch(() => null);
    if (gen !== loadGen || overlay.classList.contains('hidden')) return;
    if (!dataUrl) {
      media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu indisponible : fichier illisible ou trop volumineux (25 Mo max).' }));
      return;
    }
    media.replaceChildren(el('img', { src: dataUrl, alt: item.name }));
    return;
  }
  if (isVideo(item.name) || item.mime.startsWith('video/')) {
    try {
      media.replaceChildren(el('p', { class: 'muted', text: 'Préparation de la vidéo…' }));
      const path = await invoke('preview_video_prepare', { deviceId: state.phone.device, itemId: item.id });
      if (gen !== loadGen || overlay.classList.contains('hidden')) {
        previewVideoPath = path;
        await releasePreviewVideo();
        return;
      }
      previewVideoPath = path;
      const src = convertSrc(path);
      media.replaceChildren(el('video', { src, controls: 'true', autoplay: 'true', preload: 'auto' }));
    } catch (e) {
      // Repli silencieux : aucun journal par clic, message simple dans l'aperçu.
      media.replaceChildren(el('p', { class: 'muted', text: 'Vidéo indisponible pour ce fichier.' }));
    }
    return;
  }
  if (!isImage(item)) {
    media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu indisponible pour ce type de fichier.' }));
    return;
  }
  try {
    // Œil : aperçu grand format demandé à la demande (full), indépendant des vignettes en échec.
    const base64 = await invoke('phone_thumb', { deviceId: state.phone.device, itemId: item.id, full: true });
    if (gen !== loadGen || overlay.classList.contains('hidden')) return;
    if (base64 === null || base64 === undefined) {
      media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu indisponible pour ce fichier.' }));
      return;
    }
    media.replaceChildren(el('img', { src: `data:${imgMime(item)};base64,${base64}`, alt: item.name }));
  } catch (e) {
    // Pas de journal par clic : la cause est déjà regroupée par noteThumbFailure.
    media.replaceChildren(el('p', { class: 'muted', text: 'Aperçu indisponible pour ce fichier.' }));
  }
}

export function closePreview() {
  $('preview').classList.add('hidden');
  const media = $('preview-media');
  // Arrête la lecture avant de supprimer le fichier temporaire.
  media.querySelectorAll('video').forEach((v) => {
    v.pause();
    v.removeAttribute('src');
    v.load();
  });
  media.replaceChildren();
  releasePreviewVideo();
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

// ---------- Clic droit : Copier, Renommer, Supprimer (copie et suppression via les commandes existantes) ----------
function initContextMenu() {
  initCtxMenu();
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
    const single = state.phone.selected.size === 1 ? itemsById.get(id) : null;
    const entries = [
      ['Copier vers la destination', () => emit('transfer-dest', selectedIds())],
      ['Supprimer du téléphone', () => emit('delete-phone', selectedIds())],
    ];
    if (single) {
      entries.splice(1, 0, ['Renommer…', () => renameItem(single)]);
    }
    showCtxMenu(e.clientX, e.clientY, entries);
  });
}

// Rendu des tuiles d'un dossier local (mode X:\). Vignettes via local_thumb (root valide), jamais phone_thumb.
function renderLocalEntries(root, entries) {
  resetView();
  // Sélection locale resynchronisée avec le dossier affiché : un chemin d'un autre dossier ne reste pas coché.
  // Changement de dossier : la sélection disque repart à zéro avant le rendu.
  localSel.clear();
  emitSelection();
  renderBreadcrumb();
  for (const e of entries) {
    const item = {
      id: e.path,
      name: e.name,
      path: e.path,
      is_dir: e.is_dir,
      size: e.size || 0,
      date: typeof e.modified === 'number' ? e.modified * 1000 : null,
      mime: '',
      local: true,
    };
    addPhoneItem(item);
    if (!item.is_dir && isImage(item)) {
      localThumbFor(root, item);
    }
  }
  $('phone-empty').classList.add('hidden');
}

// Vignette locale : local_thumb (data: URL en base64), repli sur l'icône si indisponible.
async function localThumbFor(root, item) {
  // La racine doit contenir le fichier : on prend le volume (X:\) plutôt que le dossier affiché.
  const volRoot = /^[A-Za-z]:/.test(item.path) ? item.path.slice(0, 3) : root;
  const url = await localThumb(volRoot, item.path);
  if (!url) return;
  const tile = tiles.get(item.id);
  const thumb = tile && tile.querySelector('.thumb');
  if (thumb) thumb.replaceChildren(el('img', { src: url, alt: '', loading: 'lazy' }));
}

// Renommage d'un élément du téléphone (commande phone_rename). Refus ou collision affichés tels quels.
async function renameItem(item) {
  // Mode local : le renommage WPD n'est pas utilisé (la source locale n'est pas un appareil).
  if (item.local || isLocalSourceActive()) {
    toast('Renommage indisponible en mode disque : utilisez l’Explorateur.');
    return;
  }
  const name = window.prompt('Nouveau nom :', item.name);
  if (!name || !name.trim() || name.trim() === item.name) return;
  try {
    await invoke('phone_rename', { deviceId: state.phone.device, itemId: item.id, newName: name.trim() });
    toast(`Renommé : ${name.trim()}`);
    log(`Renommé sur ${locatif(phoneLabel())} : ${item.name} → ${name.trim()}`, 'ok');
    emit('phone-refresh', null);
  } catch (e) {
    toast('Renommage refusé. Voir le journal.');
    log(`Renommage impossible : ${errText(e)}`, 'error');
  }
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
// Glisser-déposer PC -> téléphone : copie seulement, dans le dossier affiché (jamais en racine).
function setupPhoneDrop() {
  const panel = $('phone-panel');
  const canDrop = () => {
    const id = state.phone.currentId;
    return Boolean(state.phone.device) && Boolean(id) && id !== 'DEVICE';
  };
  // dragenter est requis pour que le dépôt soit accepté par la webview ; dragover règle l'effet « copie ».
  const accept = (e) => {
    if (!state.drag || state.drag.source !== 'dest' || !canDrop()) return;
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
    if (!drag || drag.source !== 'dest' || !canDrop()) return;
    if (readOnlyIos) {
      toast('iPhone en lecture seule : impossible d’y copier des fichiers. Utilisez la copie depuis l’iPhone vers le PC.');
      log('Envoi refusé : appareil Apple en lecture seule (iOS).', 'error');
      return;
    }
    emit('transfer-phone', drag.ids);
  });
}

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
