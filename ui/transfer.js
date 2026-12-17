// Transferts : copie, couper/déplacer, coller, suppression sur le téléphone, avec progression.
// Contrat : phone_export(device_id, item_id, dest_dir) -> ok | err ; phone_delete(device_id, item_id) -> ok | err.
import { state, emit, on, invoke, log, errText, progress, toast, askConfirm } from './core.js';
import { itemFor, removeItems } from './phone.js';

let busy = false;

// Les autres modules demandent une copie ou une suppression par événement, sans import circulaire.
on('transfer-dest', (ids) => transferToDest(ids));
on('delete-phone', (ids) => deleteFromPhone(ids));

const nameOf = (id) => itemFor(id)?.name || id;

// ---------- Copie téléphone -> destination ----------
export async function transferToDest(ids) {
  if (!ids || !ids.length) return false;
  if (!state.phone.device) {
    toast('Aucun téléphone connecté.');
    return false;
  }
  if (!state.dest) {
    toast('Choisissez un dossier de destination.');
    return false;
  }
  return copyPhoneItems(ids, false);
}

// Copie élément par élément : la destination se met à jour à chaque fichier arrivé.
async function copyPhoneItems(ids, moveAfter) {
  if (busy) {
    toast('Un transfert est déjà en cours.');
    return false;
  }
  busy = true;
  emit('busy', true);
  const total = ids.length;
  const copied = [];
  let failed = 0;
  try {
    for (let i = 0; i < total; i++) {
      const id = ids[i];
      const name = nameOf(id);
      progress(`Copie ${i + 1} / ${total} : ${name}`, i, total);
      try {
        // phone_export renvoie « ok » ; une erreur remonte comme exception.
        await invoke('phone_export', { deviceId: state.phone.device, itemId: id, destDir: state.dest });
        copied.push(id);
        log(`Copié : ${name}`, 'ok');
      } catch (e) {
        failed++;
        log(`${name} : ${errText(e)}`, 'error');
      }
      emit('dest-refresh');
    }
    progress(null);

    if (moveAfter && copied.length) {
      const removed = await deletePhoneItems(copied, false);
      removeItems(removed);
    }
    const summary = `${copied.length} élément(s) transféré(s)${failed ? `, ${failed} en erreur` : ''}.`;
    toast(summary);
    log(summary, failed ? 'error' : 'ok');
  } finally {
    progress(null);
    busy = false;
    emit('busy', false);
  }
  return true;
}

// ---------- Presse-papiers : copier, couper, coller ----------
export function copySelection(ids) {
  if (!ids.length) return;
  state.clip = { rels: [...ids], cut: false };
  announceClip(`${ids.length} élément(s) copié(s).`);
}

export function cutSelection(ids) {
  if (!ids.length) return;
  state.clip = { rels: [...ids], cut: true };
  announceClip(`${ids.length} élément(s) coupé(s). Collez-les dans la destination pour les déplacer.`);
}

export async function pasteToDest() {
  const clip = state.clip;
  if (!clip) {
    toast('Rien à coller : copiez ou coupez d’abord des éléments.');
    return;
  }
  if (clip.cut) {
    const ok = await askConfirm(
      `Déplacer ${clip.rels.length} élément(s) vers la destination ? Ils seront supprimés du téléphone après la copie.`,
      'Déplacer',
      true,
    );
    if (!ok) return;
    state.clip = null;
    emit('clip', null);
    await copyPhoneItems(clip.rels, true);
  } else {
    await copyPhoneItems(clip.rels, false);
  }
}

function announceClip(text) {
  emit('clip', state.clip);
  toast(text);
  log(text);
}

// ---------- Couper/déplacer en un geste ----------
export async function moveToDest(ids) {
  if (!ids.length) return;
  const ok = await askConfirm(
    `Déplacer ${ids.length} élément(s) vers la destination ? Ils seront supprimés du téléphone après la copie.`,
    'Déplacer',
    true,
  );
  if (ok) await copyPhoneItems(ids, true);
}

// ---------- Suppression sur le téléphone (avec confirmation) ----------
export async function deleteFromPhone(ids) {
  if (!ids.length) return;
  if (!state.phone.device) {
    toast('Aucun téléphone connecté.');
    return;
  }
  const ok = await askConfirm(
    `Supprimer définitivement ${ids.length} élément(s) du téléphone ? Cette action est irréversible.`,
    'Supprimer',
    true,
  );
  if (!ok) return;
  if (busy) {
    toast('Un transfert est déjà en cours.');
    return;
  }
  busy = true;
  emit('busy', true);
  try {
    const removed = await deletePhoneItems(ids, true);
    removeItems(removed);
    const text = `${removed.length} élément(s) supprimé(s) du téléphone.`;
    toast(text);
    log(text, removed.length === ids.length ? 'ok' : 'error');
  } finally {
    progress(null);
    busy = false;
    emit('busy', false);
  }
}

// Renvoie les identifiants effectivement supprimés. Une erreur est journalisée, sans arrêter la suite.
async function deletePhoneItems(ids, showProgress) {
  const removed = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const name = nameOf(id);
    if (showProgress) progress(`Suppression ${i + 1} / ${ids.length} : ${name}`, i, ids.length);
    try {
      await invoke('phone_delete', { deviceId: state.phone.device, itemId: id });
      removed.push(id);
      log(`Supprimé du téléphone : ${name}`, 'ok');
    } catch (e) {
      log(`${name} : ${errText(e)}`, 'error');
    }
  }
  if (showProgress) progress(null);
  return removed;
}
