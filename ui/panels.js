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
  // Le choix du panneau gauche n'est pas écrasé ici : renderSourceSelect le réconcilie (un lecteur C: choisi est conservé).
  emit('registry', registry);
}

export function allSupports() {
  return [...registry.local, ...(registry.wpd ? [registry.wpd] : [])];
}

// Normalisation pour la déduplication : trim, minuscules, sans lettre « (X:) », sans préfixe « Disque ».
export function normName(s) {
  return String(s || '')
    .replace(/\s*\([A-Za-z]:\)\s*$/, '')
    .replace(/^\s*disque\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Liste unifiée pour les menus : tous les volumes locaux (lecteur système inclus, marqué) + téléphone WPD.
// isSystem / canEject : le lecteur système est affiché mais jamais éjectable.
// Libellé fusionné « Nom (X:) » ; un WPD sans lettre est masqué s'il correspond à un volume local déjà listé.
export function unifiedSupports() {
  const local = registry.local.map((d) => {
    const isSystem = /^C:/i.test(d.path || '');
    const letter = (d.path || '').slice(0, 2).toUpperCase();
    // Nom réel sans lettre éventuelle ; repli « Disque » seulement si le label est vide.
    const base = String(d.label || '').replace(/\s*\([A-Za-z]:\)\s*$/, '').trim() || 'Disque';
    return {
      ...d,
      base,
      label: `${base} (${letter})`,
      isSystem,
      canEject: !isSystem && /^[A-Za-z]:\\$/.test(d.path || ''),
    };
  });
  // Doublon : WPD dont le nom normalisé correspond à un volume local (toutes lettres confondues).
  // Le label WPD générique (« Disque … », « Téléphone ») ne sert pas de clé de comparaison.
  const names = new Set(local.map((d) => normName(d.base)).filter(Boolean));
  const wpdName = normName(registry.wpd ? registry.wpd.label : '');
  const generic = !wpdName || /^(t[ée]l[ée]phone|disque)\b/.test(wpdName);
  const wpd = registry.wpd && !(!generic && names.has(wpdName))
    ? [{ ...registry.wpd, isSystem: false, canEject: false }]
    : [];
  return [...local, ...wpd];
}

// Titre en gras du panneau gauche selon le support choisi : C: -> « PC portable », téléphone -> « Téléphone », volume -> son libellé.
export function supportTitle(sup) {
  if (!sup) return 'Téléphone';
  if (sup.isSystem) return 'PC portable';
  if (sup.kind === 'wpd') return 'Téléphone';
  return sup.label;
}
