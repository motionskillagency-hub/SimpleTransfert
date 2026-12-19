// Modèle unique des panneaux : un état par panneau (left = téléphone, right = destination)
// et un registre commun des supports (Local = disques, clés USB, SSD ; WPD = téléphone).
import { invoke, emit } from './core.js';

// Registre commun : une seule liste, lue par les deux panneaux.
// Entrée : { kind: 'local' | 'wpd', key, label, path? , deviceId? }
export const registry = { local: [], wpd: null };

function newPanel(kind) {
  return { kind, support: null, path: '', selection: new Set(), sort: 'default', view: '' };
}

// left : panneau téléphone (WPD). right : panneau destination (Local).
export const panels = { left: newPanel('wpd'), right: newPanel('local') };

// Supports locaux (disques, clés USB, disques externes) via list_drives.
export async function loadLocalSupports() {
  const drives = await invoke('list_drives');
  registry.local = drives.map((d) => ({ kind: 'local', key: `local:${d.path}`, label: d.label, path: d.path }));
  emit('registry', registry);
  return registry.local;
}

// Support WPD (téléphone) : appelé par la détection USB. null = aucun téléphone.
export function setWpdSupport(device) {
  registry.wpd = device
    ? { kind: 'wpd', key: `wpd:${device.device_id}`, label: device.name || 'Téléphone', deviceId: device.device_id }
    : null;
  panels.left.support = registry.wpd;
  emit('registry', registry);
}

export function allSupports() {
  return [...registry.local, ...(registry.wpd ? [registry.wpd] : [])];
}
