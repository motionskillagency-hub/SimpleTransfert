// Repères de doublons (Lot 2) : un élément déjà transféré ou déjà présent dans la destination.
// Les fichiers ne sont jamais lus : seuls les noms et tailles sont comparés côté Rust.
import { state, invoke, log, errText } from './core.js';

// id d'élément WPD -> vrai si déjà transféré (historique) ou présent dans la destination courante.
const marks = new Map();
let markedDest = '';

// Vérifie un lot d'éléments du téléphone. Les dossiers ne sont jamais marqués.
export async function checkItems(items) {
  const files = items.filter((i) => !i.is_dir);
  if (!files.length) return;
  const payload = files.map((i) => ({ name: i.name, size: i.size || 0 }));
  let inHistory = [];
  let inDest = [];
  try {
    inHistory = await invoke('history_check', { items: payload });
  } catch (e) {
    log(`Historique des transferts illisible : ${errText(e)}`, 'error');
  }
  if (state.dest) {
    try {
      inDest = await invoke('dest_check', { dir: state.dest, items: payload });
    } catch (e) {
      log(`Vérification du dossier de destination impossible : ${errText(e)}`, 'error');
    }
  }
  files.forEach((item, i) => {
    marks.set(item.id, Boolean(inHistory[i]) || Boolean(inDest[i]));
  });
}

// Vrai si l'élément doit afficher l'icône carte mémoire verte.
export function isMarked(id) {
  return marks.get(id) === true;
}

// Revérifie la destination quand elle change (les repères de présence dépendent du dossier).
export async function refreshDestMarks(items) {
  if (state.dest === markedDest) return;
  markedDest = state.dest;
  await checkItems(items);
}

// Après une copie réussie, l'élément est marqué sans attendre une nouvelle vérification.
export function markTransferred(id) {
  marks.set(id, true);
}

export function clearMarks() {
  marks.clear();
  markedDest = '';
}

