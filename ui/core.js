// Utilitaires partagés : état, bus d'événements, appels au backend Rust, icônes, confirmation.

export const state = {
  dest: '',            // dossier de destination (= dossier affiché à droite)
  drag: null,          // éléments en cours de glisser-déposer : { source, rels }
  clip: null,          // presse-papiers : { rels, cut }
  busy: false,         // une copie ou une suppression est en cours
  logs: [],            // journal, le plus récent en premier
  phone: { device: null, items: [], selected: new Set(), thumbs: new Map(), auto: false, anchor: null },
  local: { path: '', driveKey: '' },
};

// ---------- Bus d'événements léger (évite les imports circulaires) ----------
const listeners = {};
export function on(name, fn) {
  (listeners[name] ||= []).push(fn);
}
export function emit(name, data) {
  (listeners[name] || []).forEach((fn) => fn(data));
}

export const $ = (id) => document.getElementById(id);

// ---------- Appels au backend Rust ----------
export function invoke(cmd, args = {}) {
  const core = window.__TAURI__ && window.__TAURI__.core;
  if (!core) {
    return Promise.reject('SimpleTransfert doit être lancé comme application, pas dans un navigateur.');
  }
  return core.invoke(cmd, args);
}

export function convertSrc(path) {
  return window.__TAURI__.core.convertFileSrc(path);
}

export function errText(e) {
  const text = typeof e === 'string' ? e : (e && e.message) || String(e);
  return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}

// ---------- Journal, messages, progression ----------
export function log(text, level = 'info') {
  state.logs.unshift({ time: new Date(), text, level });
  if (state.logs.length > 500) state.logs.length = 500;
  emit('log', state.logs[0]);
}
export function toast(text) {
  emit('toast', text);
}
export function status(text) {
  emit('status', text);
}
export function progress(label, done, total, side = 'phone') {
  emit('progress', { label, done, total, side });
}

// Fin d'une opération : la barre du panneau passe à « OK » avec son compteur.
export function progressEnd(side, summary) {
  emit('progress-end', { side, summary });
}

// ---------- Libellés des boutons selon le support (téléphone, PC, clé, SSD...) ----------
const VOWEL_RE = /^[aeiouyâêéèëîïôûàäh]/i;
const FEM_RE = /^(clé|cle|carte)/i;
// Première lettre en minuscule, sauf les sigles (SSD, PC).
function lowerFirst(s) {
  return /^[A-Z]{2,}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);
}
// « du téléphone », « de la Clé USB », « de l'iPhone »
export function genitif(support) {
  const s = lowerFirst(support);
  if (VOWEL_RE.test(s)) return `de l'${s}`;
  return FEM_RE.test(s) ? `de la ${s}` : `du ${s}`;
}
// « le téléphone », « la Clé USB », « l'iPhone »
export function locatif(support) {
  const s = lowerFirst(support);
  if (VOWEL_RE.test(s)) return `l'${s}`;
  return FEM_RE.test(s) ? `la ${s}` : `le ${s}`;
}
export function copyLabel(support) {
  return support ? `Copier vers ${locatif(support)}` : 'Copier';
}
export function deleteLabel(support, n) {
  return n && support ? `Supprimer ${genitif(support)} (${n})` : 'Supprimer';
}

// Nom du support actif du téléphone (« téléphone », « SSD externe »…) pour les messages du journal.
export function phoneLabel() {
  return state.phone.label || 'téléphone';
}

// Compteur de sélection : nom complet (ellipsé, avec infobulle) juste avant « X sélectionné(s) ».
export function setSelCount(node, name, n) {
  node.replaceChildren();
  if (!n) return;
  if (name) node.append(el('span', { class: 'sel-name', title: name, text: name }));
  node.append(el('span', { class: 'sel-n', text: `${n} sélectionné(s)` }));
}

// ---------- Types de fichiers ----------
export function isVideo(name) {
  return ['mp4', 'mov', 'avi', 'mkv', '3gp'].includes(name.split('.').pop().toLowerCase());
}

// ---------- Icônes SVG (contenu fixe, jamais issu des fichiers) ----------
const SVG = {
  transfer: '<path d="M4 8h13l-3-3"/><path d="M20 16H7l3 3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  drive: '<rect x="3" y="6" width="18" height="10" rx="2"/><path d="M7 19h10"/><circle cx="17" cy="11" r="1"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  memory: '<rect x="3" y="7" width="18" height="11" rx="2"/><path d="M7 7V4M11 7V4M15 7V4M19 7V4"/><path d="M7 14h10"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  move: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  eject: '<path d="M12 5 5 15h14z"/><path d="M5 19h14"/>',
  up: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  logs: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};

export function svg(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG[name] || ''}</svg>`;
}

export function icon(name, extra = '') {
  const node = document.createElement('span');
  node.className = `ico ${extra}`.trim();
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = svg(name);
  return node;
}

export function hydrateIcons(root) {
  root.querySelectorAll('[data-icon]').forEach((node) => {
    node.classList.add('ico');
    node.innerHTML = svg(node.dataset.icon);
  });
}

// ---------- Création d'éléments (le texte est toujours inséré en textContent) ----------
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  node.append(...children.filter(Boolean));
  return node;
}

// ---------- Formats ----------
const UNITS = ['o', 'Ko', 'Mo', 'Go', 'To'];
export function humanSize(bytes) {
  if (bytes === null || bytes === undefined) return '';
  let n = Number(bytes);
  let i = 0;
  while (n >= 1024 && i < UNITS.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i ? n.toFixed(1) : n} ${UNITS[i]}`;
}

export function formatDate(seconds) {
  return new Date(seconds * 1000).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

// ---------- Choix à trois réponses (ex. doublons : ignorer, copier quand même, annuler) ----------
// Renvoie 'first', 'second' ou null (annulé). Réutilise la fenêtre de confirmation.
export function askChoice(text, firstLabel, secondLabel) {
  return new Promise((resolve) => {
    const box = $('confirm');
    const first = $('confirm-ok');
    const second = $('confirm-second');
    const cancel = $('confirm-cancel');
    const backdrop = box.querySelector('.overlay-backdrop');
    $('confirm-text').textContent = text;
    first.textContent = firstLabel;
    first.className = 'btn btn-primary';
    second.textContent = secondLabel;
    second.className = 'btn btn-secondary';
    second.classList.remove('hidden');
    // Un seul « Annuler » : si le second choix est lui-même « Annuler », le bouton fixe est masqué.
    const annulerIsSecond = secondLabel === 'Annuler';
    cancel.classList.toggle('hidden', annulerIsSecond);
    box.classList.remove('hidden');
    const finish = (value) => {
      box.classList.add('hidden');
      second.classList.add('hidden');
      cancel.classList.remove('hidden');
      first.onclick = null;
      second.onclick = null;
      cancel.onclick = null;
      backdrop.onclick = null;
      resolve(value);
    };
    first.onclick = () => finish('first');
    second.onclick = () => finish('second');
    cancel.onclick = () => finish(null);
    backdrop.onclick = () => finish(null);
    first.focus();
  });
}

// ---------- Confirmation avant une action destructrice ----------
export function askConfirm(text, okLabel = 'Confirmer', danger = true) {
  return new Promise((resolve) => {
    const box = $('confirm');
    const ok = $('confirm-ok');
    const cancel = $('confirm-cancel');
    const backdrop = box.querySelector('.overlay-backdrop');
    $('confirm-text').textContent = text;
    ok.textContent = okLabel;
    ok.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    box.classList.remove('hidden');
    const finish = (value) => {
      box.classList.add('hidden');
      ok.onclick = null;
      cancel.onclick = null;
      backdrop.onclick = null;
      resolve(value);
    };
    ok.onclick = () => finish(true);
    cancel.onclick = () => finish(false);
    backdrop.onclick = () => finish(false);
    ok.focus();
  });
}
