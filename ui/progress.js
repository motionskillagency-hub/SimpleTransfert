// Barres de progression par panneau : gauche (téléphone) et droite (destination), totalement indépendantes.
// Chaque barre a son propre minuteur de remise à zéro (4 s), rangé par élément dans un WeakMap.
// Structure attendue : el > .op-fill, .op-label, .op-pct ; statusEl = texte « OK · compteur ».

const RESET_MS = 4000;
const timers = new WeakMap();   // el -> { timer, statusEl }

function parts(el) {
  return {
    fill: el.querySelector('.op-fill'),
    label: el.querySelector('.op-label'),
    pct: el.querySelector('.op-pct'),
  };
}

function clearTimer(el) {
  const state = timers.get(el);
  if (state && state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
}

function clearStatus(statusEl) {
  if (!statusEl) return;
  statusEl.textContent = '';
  statusEl.classList.remove('status-ok');
}

// Remise à zéro complète : minuteur annulé, barre masquée, statut « OK » effacé.
function resetNow(el) {
  const state = timers.get(el);
  clearTimer(el);
  const p = parts(el);
  p.fill.style.width = '0%';
  p.label.textContent = '';
  p.pct.textContent = '';
  el.classList.remove('is-ok');
  el.classList.add('hidden');
  if (state) clearStatus(state.statusEl);
}

// Démarre une opération : annule le minuteur, efface l'état « OK » précédent, affiche la barre à 0 %.
export function progressStart(el, label, statusEl) {
  clearTimer(el);
  clearStatus(statusEl);
  el.classList.remove('is-ok', 'hidden');
  const p = parts(el);
  p.fill.style.width = '0%';
  p.label.textContent = label || '';
  p.pct.textContent = '0 %';
  timers.set(el, { timer: null, statusEl });
}

export function progressUpdate(el, label, pct) {
  const value = Math.min(100, Math.max(0, Math.round(Number(pct) || 0)));
  const p = parts(el);
  p.fill.style.width = `${value}%`;
  p.label.textContent = label || '';
  p.pct.textContent = `${value} %`;
  el.classList.remove('hidden');
}

// Fin d'opération : barre pleine, « OK » fixe + compteur, remise à zéro automatique après 4 s.
export function progressDone(el, label, statusEl, summary, onReset) {
  clearTimer(el);
  const target = statusEl || (timers.get(el) || {}).statusEl || null;
  const p = parts(el);
  p.fill.style.width = '100%';
  p.label.textContent = label || 'Terminé';
  p.pct.textContent = '100 %';
  el.classList.add('is-ok');
  el.classList.remove('hidden');
  if (target) {
    target.textContent = `OK · ${summary || ''}`.trim();
    target.classList.add('status-ok');
  }
  const state = { timer: null, statusEl: target };
  state.timer = setTimeout(() => {
    resetNow(el);
    if (typeof onReset === 'function') onReset();
  }, RESET_MS);
  timers.set(el, state);
}

// Annulation du minuteur et remise à zéro immédiate (clic sur la barre, nouvelle copie).
export function progressCancelReset(el) {
  resetNow(el);
}
