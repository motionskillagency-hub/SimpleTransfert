//! Historique local des transferts réussis et détection des doublons (Lot 2).
//! - history.json est stocké dans le dossier de données de l'application (écriture atomique).
//! - Clé légère : nom normalisé (sans espaces autour, minuscules) + taille en octets.
//! - Dossier de destination : listing léger (noms et tailles seulement), mis en cache quelques secondes.
//!   Les fichiers ne sont jamais lus pendant ce contrôle.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

/// Un transfert réussi, tel qu'enregistré dans history.json.
#[derive(Serialize, Deserialize, Clone)]
pub struct HistoryEntry {
    pub name: String,
    pub size: u64,
    /// Date de l'élément en millisecondes epoch, si elle était disponible.
    pub date: Option<i64>,
    /// Dossier de destination du transfert.
    pub dest: String,
    /// Moment du transfert en millisecondes epoch.
    pub at: i64,
}

/// Élément à vérifier : le nom et la taille suffisent.
#[derive(Deserialize)]
pub struct CheckItem {
    pub name: String,
    pub size: u64,
}

const MAX_ENTRIES: usize = 100_000;
const DEST_TTL: Duration = Duration::from_secs(10);

struct Store {
    path: PathBuf,
    entries: Vec<HistoryEntry>,
    keys: HashSet<String>,
}

type Listing = (Instant, Arc<HashMap<String, u64>>);

static STORE: Mutex<Option<Store>> = Mutex::new(None);
static DEST_CACHE: Mutex<Option<HashMap<String, Listing>>> = Mutex::new(None);

fn norm(name: &str) -> String {
    name.trim().to_lowercase()
}

fn key(name: &str, size: u64) -> String {
    format!("{}\u{1f}{size}", norm(name))
}

fn log(message: &str) {
    eprintln!("[historique] {message}");
}

/// Charge history.json depuis le dossier de données de l'application.
fn load(app: &tauri::AppHandle) -> Result<Store, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("dossier de données indisponible : {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("création du dossier de données impossible : {e}"))?;
    let path = dir.join("history.json");
    let entries: Vec<HistoryEntry> = match fs::read(&path) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(entries) => entries,
            Err(e) => {
                // Fichier illisible : il est mis de côté pour ne pas être écrasé, puis on repart à vide.
                log(&format!("historique illisible ({e}), fichier mis de côté"));
                let _ = fs::rename(&path, dir.join("history.corrupt.json"));
                Vec::new()
            }
        },
        Err(_) => Vec::new(),
    };
    let keys = entries.iter().map(|e| key(&e.name, e.size)).collect();
    Ok(Store { path, entries, keys })
}

/// Accès à l'historique en mémoire (chargé une seule fois, puis gardé pour la session).
fn with_store<T>(app: &tauri::AppHandle, f: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
    let mut guard = STORE.lock().map_err(|_| "historique verrouillé".to_string())?;
    if guard.is_none() {
        *guard = Some(load(app)?);
    }
    match guard.as_mut() {
        Some(store) => f(store),
        None => Err("historique indisponible".to_string()),
    }
}

/// Écriture atomique : fichier temporaire, puis remplacement.
fn save(store: &Store) -> Result<(), String> {
    let bytes = serde_json::to_vec(&store.entries).map_err(|e| format!("encodage de l'historique impossible : {e}"))?;
    let tmp = store.path.with_extension("json.tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("écriture de l'historique impossible : {e}"))?;
    fs::rename(&tmp, &store.path).map_err(|e| format!("enregistrement de l'historique impossible : {e}"))
}

/// history_add(entries) : enregistre les transferts réussis (un seul écrit disque par lot).
#[tauri::command]
pub fn history_add(app: tauri::AppHandle, entries: Vec<HistoryEntry>) -> Result<usize, String> {
    let count = entries.len();
    with_store(&app, |store| {
        for entry in entries {
            store.keys.insert(key(&entry.name, entry.size));
            store.entries.push(entry);
        }
        if store.entries.len() > MAX_ENTRIES {
            let excess = store.entries.len() - MAX_ENTRIES;
            store.entries.drain(..excess);
            store.keys = store.entries.iter().map(|e| key(&e.name, e.size)).collect();
        }
        save(store)
    })?;
    // Le contenu des dossiers de destination a pu changer : le cache n'est plus valable.
    if let Ok(mut cache) = DEST_CACHE.lock() {
        *cache = None;
    }
    eprintln!("[historique] {count} transfert(s) enregistré(s)");
    Ok(count)
}

/// history_check(items) -> [bool] : vrai si un élément de même nom et même taille a déjà été transféré.
#[tauri::command]
pub fn history_check(app: tauri::AppHandle, items: Vec<CheckItem>) -> Result<Vec<bool>, String> {
    with_store(&app, |store| {
        Ok(items
            .iter()
            .map(|i| store.keys.contains(&key(&i.name, i.size)))
            .collect())
    })
}

/// dest_check(dir, items) -> [bool] : vrai si un fichier de même nom et même taille est déjà dans `dir`.
/// Un dossier inaccessible ne produit pas d'erreur : aucun élément n'y est repéré.
#[tauri::command]
pub async fn dest_check(dir: String, items: Vec<CheckItem>) -> Result<Vec<bool>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let listing = dest_listing(&dir);
        items
            .iter()
            .map(|i| listing.get(&norm(&i.name)) == Some(&i.size))
            .collect()
    })
    .await
    .map_err(|e| format!("vérification du dossier interrompue : {e}"))
}

/// Liste légère (noms et tailles des fichiers) d'un dossier, gardée quelques secondes en cache.
fn dest_listing(dir: &str) -> Arc<HashMap<String, u64>> {
    let mut guard = match DEST_CACHE.lock() {
        Ok(g) => g,
        Err(_) => return Arc::new(HashMap::new()),
    };
    let cache = guard.get_or_insert_with(HashMap::new);
    if let Some((at, listing)) = cache.get(dir) {
        if at.elapsed() < DEST_TTL {
            return Arc::clone(listing);
        }
    }
    let mut map = HashMap::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    map.insert(norm(&entry.file_name().to_string_lossy()), meta.len());
                }
            }
        }
    }
    let listing = Arc::new(map);
    cache.insert(dir.to_string(), (Instant::now(), Arc::clone(&listing)));
    listing
}
