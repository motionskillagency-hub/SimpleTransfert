// Menu « Affichage » façon Explorateur Windows, un réglage par panneau (Téléphone, Destination).
// Le mode est porté par l'attribut data-view du panneau ; styles.css adapte les grilles.
// Le menu est rattaché à <body> et positionné en fixed : il n'est jamais rogné par le panneau.
import { $, el } from './core.js';

const KEY_PREFIX = 'st-view-';
const LEGACY_KEY = 'st-view';
const DEFAULT_VIEW = 'm';

export const VIEW_MODES = [
  { id: 'xl', label: 'Très grandes icônes' },
  { id: 'l', label: 'Grandes icônes' },
  { id: 'm', label: 'Icônes moyennes' },
  { id: 's', label: 'Petites icônes' },
  { id: 'list', label: 'Liste' },
  { id: 'details', label: 'Détails' },
  { id: 'tiles', label: 'Mosaïques' },
  { id: 'content', label: 'Contenu' },
];

const PANELS = {
  phone: { btn: 'phone-view-btn', menu: 'phone-view-menu', panel: 'phone-panel' },
  dest: { btn: 'dest-view-btn', menu: 'dest-view-menu', panel: 'dest-panel' },
};

const current = {
  phone: readStored('phone'),
  dest: readStored('dest'),
};
let openPanel = null;

function readStored(panel) {
  try {
    const value = localStorage.getItem(KEY_PREFIX + panel) ?? localStorage.getItem(LEGACY_KEY);
    return VIEW_MODES.some((m) => m.id === value) ? value : DEFAULT_VIEW;
  } catch (e) {
    return DEFAULT_VIEW;
  }
}

export function currentView(panel = 'phone') {
  return current[panel];
}

export function setView(id, panel = 'phone') {
  if (!VIEW_MODES.some((m) => m.id === id) || !PANELS[panel]) return;
  current[panel] = id;
  try {
    localStorage.setItem(KEY_PREFIX + panel, id);
  } catch (e) {
    // Stockage indisponible : le mode reste actif pour la session.
  }
  apply(panel);
}

// Données du panneau (data-view) et coche de l'option active dans son menu.
function apply(panel) {
  const host = $(PANELS[panel].panel);
  if (host) host.dataset.view = current[panel];
  const box = $(PANELS[panel].menu);
  if (!box) return;
  box.querySelectorAll('.menu-item[data-view]').forEach((item) => {
    const active = item.dataset.view === current[panel];
    item.classList.toggle('is-active', active);
    item.setAttribute('aria-checked', String(active));
  });
}

// Place le menu sous le bouton, ou au-dessus si l'espace manque, toujours dans la fenêtre.
function place(button, box) {
  const r = button.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}

function closeMenus() {
  openPanel = null;
  Object.values(PANELS).forEach(({ btn, menu }) => {
    $(menu)?.classList.add('hidden');
    $(btn)?.setAttribute('aria-expanded', 'false');
  });
}

function toggleMenu(panel) {
  const { btn, menu } = PANELS[panel];
  const button = $(btn);
  const box = $(menu);
  const wasOpen = openPanel === panel;
  closeMenus();
  if (wasOpen) return;
  box.classList.remove('hidden');   // visible avant mesure
  place(button, box);
  button.setAttribute('aria-expanded', 'true');
  openPanel = panel;
}

function buildMenu(panel) {
  const { btn, menu } = PANELS[panel];
  const button = $(btn);
  const box = $(menu);
  if (!button || !box) return;
  document.body.append(box);   // hors du panneau : aucun rognage
  box.replaceChildren(
    ...VIEW_MODES.map((m) =>
      el(
        'button',
        {
          class: 'menu-item',
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': 'false',
          'data-view': m.id,
          onclick: (e) => {
            e.stopPropagation();
            setView(m.id, panel);
            closeMenus();
          },
        },
        el('span', { class: 'menu-dot', 'aria-hidden': 'true' }),
        el('span', { text: m.label }),
      ),
    ),
  );
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMenu(panel);
  });
}

// Date d'élément (ms epoch) au format court français, ou chaîne vide si absente.
export function fmtDate(ms) {
  return typeof ms === 'number' && ms > 0 ? new Date(ms).toLocaleDateString('fr-FR') : '';
}

// Type lisible d'un fichier : extension en majuscules, ou « Dossier ».
export function fileType(name, isDir) {
  if (isDir) return 'Dossier';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : 'Fichier';
}

function initView() {
  buildMenu('phone');
  buildMenu('dest');
  Object.keys(PANELS).forEach((panel) => apply(panel));
  document.addEventListener('click', closeMenus);
  window.addEventListener('resize', closeMenus);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenus();
  });
}

// Le module est chargé après le DOM : le menu est prêt dès son import.
initView();
