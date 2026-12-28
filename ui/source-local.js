// Source locale (volume X:\ hors C:) pour le panneau gauche.
// Module isolé : n'utilise ni wpd_list, ni phone_thumb, ni preview_video_prepare, ni state.phone.
// Non importé pour l'instant : il ne change rien à l'interface tant qu'il n'est pas branché.

import { state, invoke, emit, on, errText, log } from './core.js';

// Sélection propre à la source locale : chemins absolus, jamais state.phone.selected.
export const localSel = new Set();

// Chemin (absolu) du dossier local affiché à gauche.
export const localSource = { root: '', path: '' };

/**
 * Liste le dossier `path` (sous le volume `root`) via list_dir.
 * Renvoie les entrées telles que renvoyées par le backend :
 * { name, path, is_dir, size, modified }.
 */
// Fichiers système de Windows : masqués en lecture (le volume C: reste consultable).
const SYSTEM_EXCLUDED = /^(pagefile\.sys|swapfile\.sys|hiberfil\.sys|DumpStack.*|NTUSER\.DAT.*)$/i;

export async function listLocal(path) {
  const entries = await invoke('list_dir', { path });
  return entries.filter((e) => !SYSTEM_EXCLUDED.test(e.name));
}

/**
 * Ouvre un dossier local dans le panneau gauche.
 * `root` : racine du volume (ex. "D:\"). `path` : dossier affiché (par défaut = root).
 */
export async function openLocalSource(root, path = root) {
  localSource.root = root;
  localSource.path = path;
  // Dossier courant du disque gauche, lu par la copie droite -> gauche (repli sur le volume).
  state.leftPath = path || root;
  localSel.clear();
  emitSelection();
  let entries;
  try {
    entries = await listLocal(path);
  } catch (e) {
    const msg = errText(e);
    log(`Lecture impossible (${path}) : ${msg}`, 'error');
    return { ok: false, error: msg, entries: [] };
  }
  return { ok: true, error: null, entries };
}

// Rechargement du dossier source local demandé par une copie ou une suppression.
// La sélection ne garde que les éléments encore présents dans le dossier relu.
on('local-refresh', async () => {
  if (!localSource.path) return;
  let entries;
  try {
    entries = await listLocal(localSource.path);
  } catch (e) {
    log(`Lecture impossible (${localSource.path}) : ${errText(e)}`, 'error');
    return;
  }
  // Sélection resynchronisée : on retire seulement les chemins disparus du dossier.
  const present = new Set(entries.map((e) => e.path));
  for (const p of [...localSel]) if (!present.has(p)) localSel.delete(p);
  emitSelection();
});

/** Bascule la sélection d'un élément local (clé = chemin absolu). */
export function toggleLocal(path) {
  if (localSel.has(path)) localSel.delete(path);
  else localSel.add(path);
  emitSelection();
}

/** Émet l'événement `selection` avec les chemins locaux, sous la même forme que côté téléphone. */
export function emitSelection() {
  emit('selection', { side: 'local', count: localSel.size, ids: [...localSel] });
}

/**
 * Vignette d'une image locale, en base64 via local_thumb (null si non disponible).
 * Le backend refuse tout fichier hors de `root`.
 */
export async function localThumb(root, path) {
  try {
    return await invoke('local_thumb', { root, path });
  } catch (e) {
    // Fichiers verrouillés par Windows (os error 32) : ignorés sans polluer le journal.
    if (!/os error 32/i.test(errText(e))) log(`Miniature ignorée (${path}) : ${errText(e)}`);
    return null;
  }
}

export { state };
