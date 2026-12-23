// Bouton « Éjecter » à côté du nom de chaque panneau. Deux flux distincts, jamais mélangés :
// - Volume disque à lettre (X:\) : confirmation, eject_drive, puis toast seulement si Windows confirme le retrait.
// - Téléphone (MTP/WPD, sans lettre) : confirmation, libération de la session côté application. Jamais eject_drive.
// États : off (gris, inactif), ready (vert, prêt), busy (rouge, éjection en cours).
// Une annulation laisse le bouton en vert.
import { invoke, log, errText, toast, askConfirm, icon } from './core.js';

const MODES = ['is-off', 'is-ready', 'is-busy'];
const VOLUME_RE = /^[A-Za-z]:\\$/;   // seul un volume à lettre (ex. « E:\ ») est éjectable

// Met à jour l'apparence et l'activation du bouton. L'icône est ajoutée une seule fois.
export function setEjectState(btn, mode, title = '') {
  if (!btn) return;
  if (!btn.querySelector('.ico')) btn.prepend(icon('eject'));
  btn.classList.remove(...MODES);
  btn.classList.add(`is-${mode}`);
  btn.disabled = mode !== 'ready';
  btn.title = title;
}

// Téléphone (MTP/WPD) : pas de lettre de lecteur, donc jamais d'appel à eject_drive.
// Confirmation, libération de la sélection côté application, message de débranchement, journal.
export async function releaseMtp(btn, { name, onRelease }) {
  const confirmed = await askConfirm(`Voulez-vous préparer « ${name} » pour le débranchement ?`, 'Oui', false);
  if (!confirmed) return; // Non : le bouton reste vert.
  if (onRelease) onRelease();
  toast('Vous pouvez débrancher le câble du téléphone.');
  log(`${name} préparé pour le débranchement (sélection et session libérées côté application).`, 'ok');
}

// Volume disque (path = racine, ex. « E:\ ») : confirmation, éjection réelle, puis information.
export async function ejectSupport(btn, { path, label, onDone }) {
  // Garde : un périphérique sans lettre ne passe jamais par eject_drive.
  if (!VOLUME_RE.test(path || '')) {
    toast('Ce périphérique n’a pas de lettre de lecteur : utilisez le débranchement du téléphone.');
    log(`Éjection refusée (${label}) : pas de lettre de lecteur.`, 'error');
    return;
  }
  const confirmed = await askConfirm('Ce support va être éjecté. Voulez-vous effectuer cette opération ?', 'Oui', false);
  if (!confirmed) return; // Non ou fermeture : le bouton reste vert.
  setEjectState(btn, 'busy', `Éjection de ${label} en cours…`);
  try {
    // Le backend ne répond OK qu'après avoir vérifié la disparition du lecteur de Windows.
    await invoke('eject_drive', { path });
    setEjectState(btn, 'off', `${label} éjecté`);
    toast('Vous pouvez retirer le périphérique en toute sécurité.');
    log(`${label} éjecté : vous pouvez retirer le périphérique en toute sécurité.`, 'ok');
    if (onDone) onDone();
  } catch (e) {
    const msg = errText(e);
    setEjectState(btn, 'ready', `Éjecter ${label}`);
    toast(`Éjection impossible : ${msg}`);
    log(`Éjection impossible (${label}) : ${msg}`, 'error');
    // Repli : ouvre la fenêtre Windows « Retirer le périphérique en toute sécurité ».
    const open = await askConfirm('Ouvrir la gestion du retrait sécurisé de Windows pour voir ce qui bloque ?', 'Ouvrir', false);
    if (open) {
      try {
        await invoke('open_hotplug');
        log('Fenêtre « Retirer le périphérique en toute sécurité » ouverte.', 'ok');
      } catch (err) {
        log(`Ouverture impossible : ${errText(err)}`, 'error');
      }
    }
  }
}
