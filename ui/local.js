// Panneau Destination : dossier PC, clé USB, disque ou SSD externe. Liste réelle via list_dir.
// Sélection simple et multiple (clic, Ctrl, Maj, Ctrl+A), comme le panneau Téléphone.
import { state, on, emit, invoke, $, el, icon, log, errText, humanSize, formatDate, toast, askConfirm, progress, progressEnd, copyLabel, genitif, locatif, phoneLabel, setSelCount } from './core.js';
import { fileType } from './view.js';
import { setEjectState, ejectSupport } from './eject.js';
import { loadLocalSupports, panels, registry, unifiedSupports } from './panels.js';
import { showCtxMenu, initCtxMenu } from './ctxmenu.js';

let homePath = '';
let systemDrive = '';   // lettre du lecteur système, lue une fois au démarrage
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
  $('dest-eject').addEventListener('click', ejectDest);
  setupDrop();
  setupDestContextMenu();
  updateButtons();
  // Copie ou suppression (y compris depuis le téléphone) : la liste du dossier droit se recharge.
  on('dest-refresh', reloadDest);
  // Glisser-déposer depuis le panneau téléphone vers la destination : copie seulement (voir phone.js).
  on('transfer-phone', (paths) => sendToPhone(paths));

  try {
    homePath = await invoke('home_dir');
    systemDrive = (homePath.match(/^([A-Za-z]):/) || [])[1]?.toUpperCase() || '';
  } catch (e) {
    log(`Dossier personnel introuvable : ${errText(e)}`, 'error');
  }
  await loadDrives();
  // Relecture périodique : un SSD ou une clé branchée après le lancement apparaît sans redémarrer.
  setInterval(loadDrives, DRIVES_POLL_MS);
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
const DRIVES_POLL_MS = 3000;   // un support branché ou débranché est vu sans relancer l'application
let drivesKey = '';            // empreinte de la liste affichée (le menu n'est pas reconstruit inutilement)
let drivesBusy = false;
let drivesError = '';

// Lettre de lecteur en majuscules (« E: »), ou chaîne vide.
function letterOf(path) {
  return ((path || '').match(/^[A-Za-z]:/) || [''])[0].toUpperCase();
}

async function loadDrives() {
  if (drivesBusy) return;
  drivesBusy = true;
  const select = $('dest-drives');
  const before = new Set(registry.local.map((d) => letterOf(d.path)));
  try {
    // Liste de supports partagée (registre commun) : aucun libellé figé.
    const drives = await loadLocalSupports();
    drivesError = '';
    const key = drives.map((d) => `${d.path}=${d.label}`).join('|');
    if (key !== drivesKey) {
      drivesKey = key;
      const keep = select.value;
      // Même libellé « Nom (X:) » que le menu gauche ; seuls les volumes locaux sont proposés ici.
      const options = unifiedSupports().filter((s) => s.kind === 'local');
      select.replaceChildren(...options.map((d) => el('option', { value: d.path, text: d.label })));
      select.disabled = drives.length === 0;
      if (keep && [...select.options].some((o) => o.value === keep)) select.value = keep;
    }
    // Le volume affiché vient d'être débranché : la destination est remise à zéro.
    const shown = letterOf(state.dest);
    const after = new Set(drives.map((d) => letterOf(d.path)));
    if (shown && before.has(shown) && !after.has(shown)) {
      showIdle();
      toast('Le support affiché a été débranché.');
      log(`Support débranché (${shown}) : destination remise à zéro.`);
    }
    if (state.dest) syncDriveSelect(state.dest);
    // Libellé et état du bouton Éjecter recalculés avec la liste à jour.
    updateButtons();
  } catch (e) {
    const msg = errText(e);
    // Erreur répétée à chaque passe : journalisée une seule fois.
    if (msg !== drivesError) {
      drivesError = msg;
      log(`Supports indisponibles : ${msg}`, 'error');
    }
  } finally {
    drivesBusy = false;
  }
}

function syncDriveSelect(path) {
  const select = $('dest-drives');
  const match = [...select.options].find((o) => path.toUpperCase().startsWith(o.value.toUpperCase()));
  if (match) select.value = match.value;
}

// Support contenant le dossier affiché à droite : le plus long chemin de support qui préfixe la destination.
// Renvoie le libellé complet avec son article (« le PC », « le SSD externe », « la clé USB »).
// Nom brut du support affiché à droite (« PC » si aucun support ne correspond).
export function destLabel() {
  const path = (state.dest || '').toUpperCase();
  const match = path && registry.local
    .filter((d) => path.startsWith(d.path.toUpperCase()))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return match ? match.label : 'PC';
}

// Titre en gras du panneau Destination : « PC portable » pour le lecteur système, sinon le support affiché.
export function destTitle() {
  const path = state.dest || '';
  if (!path) return 'Destination';
  const letter = letterOf(path);
  if (letter && letter[0] === (systemDrive || 'C')) return 'PC portable';
  const match = registry.local
    .filter((d) => path.toUpperCase().startsWith(d.path.toUpperCase()))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!match) return 'Destination';
  const unified = unifiedSupports().find((s) => s.kind === 'local' && s.path === match.path);
  return unified ? unified.label : match.label;
}

function destSupport() {
  return genitif(destLabel());
}

// ---------- Éjection du support affiché à droite ----------
// Seuls les volumes (lettre de lecteur) sont éjectables. Le PC (dossier de l'ordinateur) ne l'est pas.
function currentVolume() {
  const path = state.dest || '';
  const match = path.match(/^([A-Za-z]):\\/);
  return match ? `${match[1].toUpperCase()}:\\` : null;
}

// Nom du support du volume (registre), ou « Disque X: » tant qu'il n'est pas listé.
function volumeLabel(volume) {
  const found = registry.local.find((d) => letterOf(d.path) === letterOf(volume));
  return found ? found.label : `Disque ${letterOf(volume)}`;
}

function updateEjectButton() {
  const btn = $('dest-eject');
  if (!btn) return;
  const volume = currentVolume();
  // Le lecteur système (lettre de %SystemDrive%) n'est jamais proposé à l'éjection.
  const isRemovable = volume && volume[0] !== (systemDrive || 'C');
  if (volume && isRemovable) {
    const label = volumeLabel(volume);
    const article = /^(clé|carte)/i.test(label) ? 'la' : 'le';
    setEjectState(btn, 'ready', `Éjecter ${article} ${label} (${letterOf(volume)})`);
  } else {
    setEjectState(btn, 'off', volume ? 'Le disque système ne peut pas être éjecté' : 'Aucun support externe affiché');
  }
}

function ejectDest() {
  // Garde : aucune éjection pendant un transfert ou une suppression (le support peut être source ou destination).
  if (state.transferBusy) {
    toast('Éjection impossible : un transfert est en cours.');
    log('Éjection refusée : un transfert ou une suppression est en cours.', 'error');
    return;
  }
  const volume = currentVolume();
  if (!volume) return;
  // Garde : la lettre envoyée à eject_drive doit être celle de l'option réellement choisie dans le menu.
  const picked = letterOf($('dest-drives').value);
  if (picked !== letterOf(volume)) {
    toast('Éjection annulée : le support choisi ne correspond pas au dossier affiché.');
    log(`Éjection annulée : le menu indique ${picked || 'aucun support'}, le dossier affiché est sur ${letterOf(volume)}.`, 'error');
    return;
  }
  ejectSupport($('dest-eject'), {
    path: volume,
    label: destLabel(),
    onDone: () => {
      // Le volume a disparu : le dossier affiché n'est plus accessible.
      showIdle();
      loadDrives();
    },
  });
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
  updateButtons();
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
  // Case carrée synchronisée avec la sélection (clic = ajout/retrait, sans effacer le reste).
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'row-check';
  check.setAttribute('aria-label', `Sélectionner ${item.name}`);
  check.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleRow(index);
  });
  const row = el(
    'li',
    { class: item.is_dir ? 'row row-dir' : 'row', title: item.name },
    check,
    rowThumb(item),
    el('span', { class: 'row-name', title: item.name, text: item.name }),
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
  // Racine = volume du fichier (X:\), pas la destination : une image d'un autre disque reste affichable.
  const volRoot = /^[A-Za-z]:/.test(item.path) ? item.path.slice(0, 3) : state.dest;
  invoke('local_thumb', { root: volRoot, path: item.path })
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

// Case carrée : ajoute ou retire une seule ligne de la sélection.
function toggleRow(index) {
  const path = items[index].path;
  if (sel.has(path)) sel.delete(path);
  else sel.add(path);
  anchor = index;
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
    const check = row.querySelector('.row-check');
    if (check) check.checked = on;
  });
  updateButtons();
}

function updateButtons() {
  const n = sel.size;
  const one = n === 1 ? items.find((i) => sel.has(i.path)) : null;
  setSelCount($('dest-sel-count'), one ? one.name : '', n);
  $('dest-delete').disabled = n === 0;
  // Libellé selon le support réellement affiché à droite (SSD externe, clé USB, PC…).
  const support = destSupport();
  $('dest-delete').textContent = n ? `Supprimer ${support} (${n})` : `Supprimer ${support}`;
  $('dest-title').textContent = destTitle();
  updateEjectButton();
  // Envoi vers le téléphone : disponible seulement si un téléphone est connecté et un dossier choisi.
  $('dest-export').disabled = n === 0 || !state.phone.device;
  $('dest-export').textContent = copyLabel(state.phone.device ? (state.phone.label || 'le téléphone') : '');
}

// Progression : barre du panneau concerné (dest pour le PC, phone pour l'envoi vers le téléphone) et journal au début et à la fin.

// ---------- Presse-papiers côté destination ----------
export function destCopy() {
  setClip(false);
}

export function destCut() {
  setClip(true);
}

function setClip(cut) {
  // Presse-papiers séparé par source : la sélection de droite porte source = 'dest'.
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
    `Supprimer définitivement ${paths.length} élément(s) sur ${locatif(destLabel())} ? Cette action est irréversible.`,
    'Supprimer',
    true,
  );
  if (!ok) return;
  let done = 0;
  let failed = 0;
  for (let i = 0; i < paths.length; i++) {
    progress(`Suppression ${destSupport()}`, i, paths.length, 'dest');
    try {
      await invoke('local_delete', { root, path: paths[i] });
      done++;
      log(`Supprimé ${destSupport()} : ${paths[i]}`, 'ok');
    } catch (e) {
      failed++;
      log(`Suppression refusée ou impossible : ${errText(e)}`, 'error');
    }
  }
  progressEnd('dest', `${done} supprimé(s)${failed ? `, ${failed} refusé(s)` : ''}`);
  toast(failed ? `${done} supprimé(s), ${failed} refusé(s) ou en erreur.` : `${done} élément(s) supprimé(s) ${destSupport()}.`);
  reloadDest();
  // Le panneau gauche (dossier local) est aussi relu : un fichier supprimé à droite ne doit pas rester affiché.
  emit('local-refresh', { source: true, dest: false });
}

// ---------- Suivi du dossier affiché : rafraîchissement hors de l'app (Explorateur Windows) ----------
// Repli par polling ciblé : seul le dossier affiché est relu, et seulement si sa liste a changé.
const WATCH_MS = 4000;
let watchKey = '';

async function watchDest() {
  const path = state.dest;
  if (!path || document.hidden || state.transferBusy) return;
  try {
    const list = await invoke('list_dir', { path });
    const key = list.map((i) => `${i.path}|${i.size}|${i.modified}`).join('\n');
    if (watchKey && key !== watchKey) reloadDest();
    watchKey = key;
  } catch (e) {
    // Dossier retiré entre deux passes : le message est géré par navigate/reloadDest.
  }
}

setInterval(watchDest, WATCH_MS);
// Au retour dans l'application (focus), la liste est relue tout de suite.
window.addEventListener('focus', () => reloadDest());

// ---------- Envoi PC -> téléphone (dossier ouvert sur le téléphone) ----------
// Un appel backend par fichier : statut par élément (ok, ignoré, erreur) et progression.
async function destToPhone() {
  // iPhone/iPad : WPD en lecture seule, l'envoi échouerait sans message clair.
  if (state.phone.readOnly) {
    toast('iPhone en lecture seule : l’envoi vers l’appareil n’est pas possible.');
    log('Envoi refusé : iPhone/iPad en lecture seule (iOS).', 'error');
    return;
  }
  // Le support réellement sélectionné à gauche décide : un disque reçoit une copie locale, un téléphone un envoi MTP.
  if (panels.left && panels.left.support && panels.left.support.kind === 'local') {
    await copyRightToLeftDisk([...sel]);
    return;
  }
  await sendToPhone([...sel]);
}

// Copie droite -> disque gauche : copy_files vers le dossier courant du SSD, erreurs journalisées par élément.
async function copyRightToLeftDisk(paths) {
  // Dossier courant du disque gauche ; à défaut, le volume actif (ex. D:\).
  const volume = panels.left.support.path || panels.left.support.root || '';
  const dest = state.leftPath || volume;
  if (!paths.length) return;
  if (!dest) {
    toast('Choisissez d’abord un dossier sur le disque à gauche.');
    log('Copie refusée : aucun dossier ouvert sur le disque gauche.', 'error');
    return;
  }
  progress(`Copie vers ${dest}`, 0, paths.length, 'phone');
  try {
    const report = await invoke('copy_files', { sources: paths, dest, onlyNew: true });
    const copied = Array.isArray(report?.copied) ? report.copied.length : 0;
    const skipped = Array.isArray(report?.skipped) ? report.skipped.length : 0;
    const errors = Array.isArray(report?.errors) ? report.errors : [];
    for (const e of errors) log(`Copie vers ${dest} : ${String(e)}`, 'error');
    log(`Copie vers ${dest} : ${copied} copié(s), ${skipped} ignoré(s), ${errors.length} en erreur.`, errors.length ? 'error' : 'ok');
    toast(`Copie : ${copied} copié(s), ${skipped} ignoré(s), ${errors.length} en erreur.`);
    emit('local-refresh', { source: true, dest: false });
  } catch (e) {
    log(`Copie impossible vers ${dest} : ${errText(e)}`, 'error');
    toast(`Copie impossible : ${errText(e)}`);
  } finally {
    progressEnd('dest', `${paths.length} élément(s) traité(s)`);
  }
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
    progress(`Envoi vers ${locatif(phoneLabel())}`, i, paths.length, 'dest');
    try {
      const status = await invoke('phone_send', { deviceId: device, parentId, source: paths[i] });
      if (status === 'ignoré') {
        counts.ignored++;
        log(`Ignoré (déjà présent sur ${locatif(phoneLabel())}) : ${paths[i]}`);
      } else {
        counts.ok++;
        log(`Envoyé vers ${locatif(phoneLabel())} : ${paths[i]}`, 'ok');
      }
    } catch (e) {
      counts.error++;
      log(`Envoi impossible : ${paths[i]} — ${errText(e)}`, 'error');
    }
  }
  progressEnd('dest', `${counts.ok} envoyé(s)${counts.error ? `, ${counts.error} en erreur` : ''}`);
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
    log(`Renommé sur ${locatif(destLabel())} : ${item.name} → ${name.trim()}`, 'ok');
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
