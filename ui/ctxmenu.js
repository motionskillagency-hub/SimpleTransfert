// Menu contextuel léger, partagé par les panneaux PC et téléphone.
// Chaque panneau fournit ses entrées au moment du clic droit : [libellé, action].
import { $ } from './core.js';

export function showCtxMenu(x, y, entries) {
  const menu = $('ctx-menu');
  menu.replaceChildren(
    ...entries.map(([label, action]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ctx-item';
      button.setAttribute('role', 'menuitem');
      button.textContent = label;
      button.addEventListener('click', () => {
        hideCtxMenu();
        action();
      });
      return button;
    }),
  );
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.classList.remove('hidden');
}

export function hideCtxMenu() {
  $('ctx-menu').classList.add('hidden');
}

// À appeler une seule fois : fermeture au clic extérieur, à Échap et au défilement.
export function initCtxMenu() {
  document.addEventListener('click', (e) => {
    if (!$('ctx-menu').contains(e.target)) hideCtxMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideCtxMenu();
  });
  document.addEventListener('scroll', hideCtxMenu, true);
}
