//! Exécution automatique Windows : valeur globale HKCU\...\AutoplayHandlers\DisableAutoplay.
//! - La valeur d'origine est sauvegardée (autoplay-backup.json) AVANT toute modification.
//! - Elle est restaurée à la fermeture propre, et au démarrage suivant si un backup subsiste (plantage).
//! - Le réglage est lu et écrit via reg.exe, sans dépendance supplémentaire.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};
use tauri::Manager;

const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\AutoplayHandlers";
const VALUE: &str = "DisableAutoplay";
/// Empêche l'ouverture d'une fenêtre console pour reg.exe.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Valeur d'origine : Some(0) ou Some(1), None si la valeur était absente.
#[derive(Serialize, Deserialize, Clone, Copy)]
struct Backup {
    previous: Option<u32>,
}

/// Réglage utilisateur, désactivé par défaut.
#[derive(Serialize, Deserialize, Default)]
struct Settings {
    #[serde(default)]
    disable_autoplay: bool,
}

#[derive(Serialize)]
pub struct AutoplayStatus {
    enabled: bool,
    backup_pending: bool,
}

fn log(message: &str) {
    eprintln!("[autoplay] {message}");
}

fn describe(value: Option<u32>) -> String {
    match value {
        Some(v) => v.to_string(),
        None => "absente".to_string(),
    }
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("dossier de données indisponible : {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("création du dossier impossible : {e}"))?;
    Ok(dir)
}

fn backup_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("autoplay-backup.json"))
}

fn reg(args: &[&str]) -> Result<Output, String> {
    use std::os::windows::process::CommandExt;
    Command::new("reg.exe")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("reg.exe indisponible : {e}"))
}

/// Lit la valeur actuelle : Some(n) si elle existe, None si elle est absente.
fn read_value() -> Result<Option<u32>, String> {
    let out = reg(&["query", KEY, "/v", VALUE])?;
    if !out.status.success() {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if line.contains(VALUE) && line.contains("REG_DWORD") {
            let hex = line.split_whitespace().last().and_then(|v| v.strip_prefix("0x"));
            if let Some(hex) = hex {
                return u32::from_str_radix(hex, 16)
                    .map(Some)
                    .map_err(|e| format!("valeur illisible : {e}"));
            }
        }
    }
    Err("valeur DisableAutoplay illisible".to_string())
}

/// Écrit la valeur (Some) ou supprime la valeur (None). Suppression d'une valeur absente = succès.
fn write_value(value: Option<u32>) -> Result<(), String> {
    match value {
        Some(v) => {
            let data = v.to_string();
            let out = reg(&["add", KEY, "/v", VALUE, "/t", "REG_DWORD", "/d", &data, "/f"])?;
            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        }
        None => {
            if read_value()?.is_none() {
                return Ok(());
            }
            let out = reg(&["delete", KEY, "/v", VALUE, "/f"])?;
            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        }
    }
}

fn write_backup(app: &tauri::AppHandle, backup: Backup) -> Result<(), String> {
    let path = backup_path(app)?;
    let bytes = serde_json::to_vec(&backup).map_err(|e| format!("encodage impossible : {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("écriture de la sauvegarde impossible : {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("enregistrement de la sauvegarde impossible : {e}"))
}

/// Restaure la valeur d'origine si un backup existe, puis supprime le backup.
/// Renvoie Ok(true) si une restauration a eu lieu.
fn restore_pending(app: &tauri::AppHandle) -> Result<bool, String> {
    let path = backup_path(app)?;
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(_) => return Ok(false),
    };
    let backup: Backup =
        serde_json::from_slice(&bytes).map_err(|e| format!("sauvegarde illisible : {e}"))?;
    write_value(backup.previous)?;
    fs::remove_file(&path).map_err(|e| format!("suppression de la sauvegarde impossible : {e}"))?;
    log(&format!("valeur d'origine restaurée ({})", describe(backup.previous)));
    Ok(true)
}

/// Sauvegarde la valeur actuelle, puis désactive l'exécution automatique.
/// Ne fait rien si un backup existe déjà (désactivation déjà faite par l'application).
fn disable(app: &tauri::AppHandle) -> Result<(), String> {
    if backup_path(app)?.exists() {
        return Ok(());
    }
    let previous = read_value()?;
    write_backup(app, Backup { previous })?;
    write_value(Some(1))?;
    log(&format!("exécution automatique désactivée (valeur précédente : {})", describe(previous)));
    Ok(())
}

fn load_settings(app: &tauri::AppHandle) -> Settings {
    let path = match data_dir(app) {
        Ok(dir) => dir.join("settings.json"),
        Err(_) => return Settings::default(),
    };
    fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_settings(app: &tauri::AppHandle, settings: &Settings) -> Result<(), String> {
    let path = data_dir(app)?.join("settings.json");
    let bytes = serde_json::to_vec(settings).map_err(|e| format!("encodage impossible : {e}"))?;
    fs::write(&path, bytes).map_err(|e| format!("enregistrement des réglages impossible : {e}"))
}

fn status(app: &tauri::AppHandle) -> Result<AutoplayStatus, String> {
    Ok(AutoplayStatus {
        enabled: load_settings(app).disable_autoplay,
        backup_pending: backup_path(app)?.exists(),
    })
}

/// Au démarrage : restaure d'abord un backup orphelin (plantage précédent), puis désactive
/// l'exécution automatique si le réglage est actif.
pub fn startup(app: &tauri::AppHandle) {
    match restore_pending(app) {
        Ok(true) => log("sauvegarde orpheline restaurée au démarrage"),
        Ok(false) => {}
        Err(e) => {
            // Sans restauration possible, on ne touche pas au réglage Windows.
            log(&format!("restauration impossible, réglage ignoré : {e}"));
            return;
        }
    }
    if load_settings(app).disable_autoplay {
        if let Err(e) = disable(app) {
            log(&format!("désactivation impossible : {e}"));
        }
    }
}

/// Fermeture propre de l'application : restaure la valeur d'origine.
pub fn restore_on_exit(app: &tauri::AppHandle) {
    if let Err(e) = restore_pending(app) {
        log(&format!("restauration à la fermeture impossible : {e}"));
    }
}

#[tauri::command]
pub fn autoplay_status(app: tauri::AppHandle) -> Result<AutoplayStatus, String> {
    status(&app)
}

/// Active ou désactive le réglage. L'activation agit tout de suite, la désactivation restaure.
#[tauri::command]
pub fn autoplay_set(app: tauri::AppHandle, enabled: bool) -> Result<AutoplayStatus, String> {
    save_settings(&app, &Settings { disable_autoplay: enabled })?;
    if enabled {
        disable(&app)?;
    } else {
        restore_pending(&app)?;
    }
    status(&app)
}

/// Bouton manuel : restaure la valeur d'origine et désactive le réglage pour éviter une
/// nouvelle désactivation au prochain démarrage.
#[tauri::command]
pub fn autoplay_restore(app: tauri::AppHandle) -> Result<String, String> {
    save_settings(&app, &Settings { disable_autoplay: false })?;
    if restore_pending(&app)? {
        Ok("Exécution automatique restaurée.".to_string())
    } else {
        Ok("Rien à restaurer : l'exécution automatique n'a pas été modifiée par l'application.".to_string())
    }
}
