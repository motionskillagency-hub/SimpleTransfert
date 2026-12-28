// Transferts : copie, couper/déplacer, coller, suppression sur le téléphone, avec progression.
// Contrat : phone_export(device_id, item_id, dest_dir) -> ok | err ; phone_delete(device_id, item_id) -> ok | err.
import { state, emit, on, invoke, log, errText, progress, progressEnd, toast, askConfirm, askChoice, genitif, locatif, phoneLabel } from './core.js';
import { destLabel } from './local.js';
import { itemFor, removeItems, refreshMark } from './phone.js';
import { checkItems, isMarked, markTransferred } from './marks.js';
import { panels } from './panels.js';
import { localSel, localSource } from './source-local.js';

let busy = false;
let copyActionSeq = 0;

// Fichiers système verrouillés par Windows en permanence : ignorés d'avance (sinon « os error 32 »).
const LOCKED_RE = /^(pagefile\.sys|swapfile\.sys|hiberfil\.sys|DumpStack.*|NTUSER\.DAT.*)$/i;
const baseName = (p) => String(p || '').split(/[\\/]/).pop() || '';
const dirOf = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');

// Garde ciblée : racine C:\ et dossiers système refusés ; un sous-dossier utilisateur reste copiable.
const SYSTEM_DIRS = /^C:\\(windows|program files|program files \(x86\)|programdata|system volume information|\$recycle\.bin|recovery|perflogs|inetpub)(\\|$)/i;
const isSystemPath = (p) => {
  const n = String(p || '').replace(/\//g, '\\').replace(/\\+$/, '');
  return /^C:$/i.test(n) || SYSTEM_DIRS.test(n);
};

// Source locale active (volume X:\ hors C:), même critère que phone.js.
function localSourceActive() {
  const s = panels.left && panels.left.support;
  return Boolean(s && s.kind === 'local' && s.canEject && !isSystemPath(s.path || s.root || ''));
}

// Normalise un chemin pour comparer : séparateurs /, casse, slash final retiré.
function normPath(p) {
  return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

// Garde source/destination : refuse source === destination, et toute relation parent/enfant.
function sameOrNested(src, dst) {
  const a = normPath(src);
  const b = normPath(dst);
  if (!a || !b) return false;
  return a === b || a.startsWith(b + '\\') || b.startsWith(a + '\\');
}

// Les autres modules demandent une copie ou une suppression par événement, sans import circulaire.
on('transfer-dest', (ids) => transferToDest(ids));
on('delete-phone', (ids) => deleteFromPhone(ids));
// Un transfert ou une suppression en cours bloque l'éjection des supports (voir local.js).
on('busy', (v) => { state.transferBusy = Boolean(v); });

const nameOf = (id) => itemFor(id)?.name || id;

// ---------- Copie téléphone -> destination ----------
export async function transferToDest(ids) {
  // Lecteur système C: : jamais une source de copie. Refus explicite, sans retomber sur le téléphone.
  const left = panels.left && panels.left.support;
  if (left && isSystemPath(left.path || left.root || '')) {
    const msg = 'Le lecteur système (C:) ne peut pas être copié ici : choisissez un disque externe ou un téléphone à gauche.';
    toast(msg);
    log(msg, 'error');
    return false;
  }
  // Source locale (volume X:\) : la sélection disque est dans localSel, pas dans les ids WPD.
  // La liste figée (lue dans #phone-grid au clic) est passée telle quelle, sans relire localSel.
  if (localSourceActive()) return copyLocalItems(Array.isArray(ids) ? [...ids] : []);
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

// Éléments déjà transférés ou déjà présents : demande ce qu'il faut faire avant la copie.
// Renvoie la liste à copier, ou null si l'utilisateur annule.
async function skipDuplicates(ids) {
  const duplicates = ids.filter((id) => isMarked(id));
  if (!duplicates.length) return ids;
  const fresh = ids.filter((id) => !isMarked(id));
  const count = duplicates.length;
  const text = `${count} fichier(s) sur ${ids.length} sont déjà transférés ou présents dans la destination.`;
  if (!fresh.length) {
    const copyAnyway = await askChoice(`${text} Il n’y a aucun nouveau fichier à copier.`, 'Copier quand même', 'Annuler');
    return copyAnyway === 'first' ? ids : null;
  }
  const choice = await askChoice(`${text} Voulez-vous ignorer ces doublons ?`, `Ignorer les doublons (${fresh.length} à copier)`, 'Tout copier');
  if (choice === 'first') return fresh;
  if (choice === 'second') return ids;
  return null;
}

// Copie élément par élément : la destination se met à jour à chaque fichier arrivé.
async function copyPhoneItems(requested, moveAfter) {
  if (busy) {
    toast('Un transfert est déjà en cours.');
    return false;
  }
  const ids = await skipDuplicates(requested);
  if (!ids) return false;
  if (!ids.length) return true;
  busy = true;
  emit('busy', true);
  const total = ids.length;
  const copied = [];
  const historyEntries = [];
  let failed = 0;
  try {
    for (let i = 0; i < total; i++) {
      const id = ids[i];
      const name = nameOf(id);
      const item = itemFor(id);
      progress(`Copie ${i + 1} / ${total} : ${name}`, i, total, 'phone');
      try {
        // phone_export renvoie « ok » ; une erreur remonte comme exception.
        await invoke('phone_export', { deviceId: state.phone.device, itemId: id, destDir: state.dest });
        copied.push(id);
        if (item && !item.is_dir) {
          historyEntries.push({
            name: item.name,
            size: item.size || 0,
            date: typeof item.date === 'number' ? item.date : null,
            dest: state.dest,
            at: Date.now(),
          });
          markTransferred(id);
          refreshMark(item);
        }
        log(`Copié : ${name}`, 'ok');
      } catch (e) {
        failed++;
        log(`${name} : ${errText(e)}`, 'error');
      }
      emit('dest-refresh');
    }
    progressEnd('phone', `${copied.length} élément(s)${failed ? `, ${failed} en erreur` : ''}`);
    await recordHistory(historyEntries);

    if (moveAfter && copied.length) {
      const removed = await deletePhoneItems(copied, false);
      removeItems(removed);
    }
    const summary = `${copied.length} élément(s) transféré(s) vers ${locatif(destLabel())}${failed ? `, ${failed} en erreur` : ''}.`;
    toast(summary);
    log(summary, failed ? 'error' : 'ok');
  } finally {
    progress(null);
    busy = false;
    emit('busy', false);
  }
  return true;
}

// ---------- Copie source locale -> destination (copy_files, only_new = true) ----------
async function copyLocalItems(paths) {
  if (busy) {
    toast('Un transfert est déjà en cours.');
    return false;
  }
  // Instantané immédiat : seuls les chemins du dossier actif partent (aucune fuite inter-dossiers).
  const activeDir = normPath(localSource.path || '');
  const outside = paths.filter((p) => activeDir && normPath(dirOf(p)) !== activeDir);
  if (outside.length) log(`Ignoré (hors du dossier affiché) : ${outside.join(', ')}.`, 'error');
  paths = [...new Set(paths.filter((p) => typeof p === 'string' && p && !outside.includes(p)))];
  const locked = paths.filter((p) => LOCKED_RE.test(baseName(p)));
  paths = paths.filter((p) => !LOCKED_RE.test(baseName(p)));
  if (locked.length) log(`Ignoré (fichier système verrouillé par Windows) : ${locked.join(', ')}.`, 'error');
  if (!paths.length) {
    toast('Sélectionnez au moins un élément à gauche (les fichiers système verrouillés sont ignorés).');
    return false;
  }
  if (!state.dest) {
    toast('Choisissez un dossier de destination.');
    return false;
  }
  // Garde : pas de copie vers soi-même, ni dans un dossier enfant ou parent de la source.
  for (const p of paths) {
    if (sameOrNested(p, state.dest)) {
      const msg = 'Copie refusée : la source et la destination se chevauchent (même dossier ou dossier imbriqué).';
      toast(msg);
      log(msg, 'error');
      return false;
    }
  }
  // Journal de diagnostic : chemins exacts envoyés, dossier de destination.
  log(`Copie locale demandée : ${paths.length} chemin(s) vers ${state.dest}`);
  for (const p of paths) log(`  envoyé : ${p}`);
  // Log de diagnostic juste avant copy_files : action, mode, taille de localSel, chemins, destination.
  const actionId = ++copyActionSeq;
  const leftNow = panels.left && panels.left.support;
  const localBrowse = Boolean(leftNow && leftNow.kind === 'local');
  log(`[action ${actionId}] source_kind=${leftNow ? leftNow.kind : 'aucune'} isLocalBrowseActive=${localBrowse} localSel_size=${localSel.size} paths=${paths.length} (${paths.join(' | ')}) dest_path=${state.dest}`);
  busy = true;
  emit('busy', true);
  try {
    progress(`Copie de ${paths.length} élément(s)…`, 0, paths.length, 'phone');
    const report = await invoke('copy_files', { sources: paths, dest: state.dest, onlyNew: true });
    log(`Retour copy_files : copied=${JSON.stringify(report?.copied ?? null)} skipped=${JSON.stringify(report?.skipped ?? null)} errors=${JSON.stringify(report?.errors ?? null)}`);
    // CopyReport renvoie des listes (copied / skipped / errors) : on compte leur longueur.
    const copied = Array.isArray(report?.copied) ? report.copied.length : Number(report?.copied || 0);
    const skipped = Array.isArray(report?.skipped) ? report.skipped.length : Number(report?.skipped || 0);
    const copiedList = Array.isArray(report?.copied) ? report.copied : [];
    const errors = Array.isArray(report?.errors) ? report.errors : [];
    progressEnd('phone', `${copied} copié(s)${skipped ? `, ${skipped} ignoré(s)` : ''}${errors.length ? `, ${errors.length} en erreur` : ''}`);
    // Journal détaillé : chaque fichier copié, puis chaque erreur, sans interrompre le lot.
    for (const name of copiedList) log(`Copié : ${name}`, 'ok');
    for (const e of errors) {
      const text = String(e);
      const hint = /os error 32/i.test(text) ? ' (fichier verrouillé par Windows ou une autre application)' : '';
      log(`Copie locale : ${text}${hint}`, 'error');
    }
    // Trois cas distincts : copiés, déjà présents (ignorés, onlyNew), erreurs (avec chemin fautif).
    const summary = `Copie : ${copied} copié(s), ${skipped} déjà présent(s) (ignoré(s)), ${errors.length} en erreur.`;
    toast(summary);
    log(summary, errors.length ? 'error' : 'ok');
    const skippedList = Array.isArray(report?.skipped) ? report.skipped : [];
    if (skipped) {
      log(`Déjà présent(s) dans la destination, non recopié(s) : ${skippedList.join(', ')}. Pour le remplacer, supprimez l’ancien fichier de la destination puis relancez la copie.`);
    }
    // Diagnostic : cible exacte de la copie, pour retrouver où un fichier est arrivé.
    log(`Cible de copie : ${state.dest}`);
    // Rechargement explicite des deux panneaux ; la sélection de droite est resynchronisée.
    emit('dest-refresh');
    emit('local-refresh', { source: true, dest: true });
  } catch (e) {
    // Diagnostic : la cible et l'erreur exacte renvoyée par le backend.
    log(`Copie locale impossible vers ${state.dest} : ${errText(e)}`, 'error');
    toast(`Copie impossible : ${errText(e)}`);
  } finally {
    progress(null);
    busy = false;
    emit('busy', false);
  }
  return true;
}

// Destination locale (depuis le panneau droit) : copie vers le volume via copy_files.
on('transfer-local-dest', (paths) => copyLocalItems(Array.isArray(paths) ? paths : []));

// Enregistre les transferts réussis dans l'historique local (un seul appel par lot).
async function recordHistory(entries) {
  if (!entries.length) return;
  try {
    await invoke('history_add', { entries });
  } catch (e) {
    log(`Historique non enregistré : ${errText(e)}`, 'error');
  }
}

// ---------- Presse-papiers : copier, couper, coller ----------
export function copySelection(ids) {
  if (!ids.length) return;
  state.clip = { rels: [...ids], cut: false, source: 'phone' };
  announceClip(`${ids.length} élément(s) copié(s).`);
}

export function cutSelection(ids) {
  if (!ids.length) return;
  state.clip = { rels: [...ids], cut: true, source: 'phone' };
  announceClip(`${ids.length} élément(s) coupé(s). Collez-les dans la destination pour les déplacer.`);
}

export async function pasteToDest() {
  const clip = state.clip;
  if (!clip) {
    toast('Rien à coller : copiez ou coupez d’abord des éléments.');
    return;
  }
  // Presse-papiers séparé par source : un élément copié depuis la destination y est déjà.
  if (clip.source === 'dest') {
    toast('Ces éléments sont déjà dans la destination.');
    return;
  }
  if (clip.source === 'local') {
    await copyLocalItems(clip.rels);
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
    `Supprimer définitivement ${ids.length} élément(s) ${genitif(phoneLabel())} ? Cette action est irréversible.`,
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
    // Anti-réinjection : un élément supprimé sort aussi du presse-papiers téléphone.
    if (state.clip && state.clip.source === 'phone' && removed.length) {
      const gone = new Set(removed);
      state.clip.rels = state.clip.rels.filter((id) => !gone.has(id));
      if (!state.clip.rels.length) {
        state.clip = null;
        emit('clip', null);
      }
    }
    const text = `${removed.length} élément(s) supprimé(s) ${genitif(phoneLabel())}.`;
    toast(text);
    log(text, removed.length === ids.length ? 'ok' : 'error');
    // Fin d'opération côté téléphone : barre à 100 %, « OK · … », remise à zéro automatique.
    progressEnd('phone', `${removed.length} supprimé(s)`);
    // Réconciliation : relecture du dossier réel (les échecs restent visibles et supprimables).
    emit('phone-refresh');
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
      log(`Supprimé ${genitif(phoneLabel())} : ${name}`, 'ok');
    } catch (e) {
      log(`${name} : ${errText(e)}`, 'error');
    }
  }
  if (showProgress) progress(null);
  return removed;
}
