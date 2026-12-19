// Sous Windows, masque la console noire en version finale (sans effet en mode dev).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs;
use std::net::UdpSocket;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
mod autoplay;
mod history;
mod wpd;

/// Un élément d'un dossier, tel qu'affiché par l'explorateur.
#[derive(Serialize)]
struct DirEntryInfo {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
    /// Date de modification, en secondes depuis 1970 (absente si inconnue).
    modified: Option<u64>,
}

/// Bilan d'une copie : ce qui a été copié, ignoré (déjà à jour) ou en erreur.
#[derive(Serialize)]
struct CopyReport {
    copied: Vec<String>,
    skipped: Vec<String>,
    errors: Vec<String>,
}

/// Dossier personnel de l'utilisateur (ex. C:\Users\Icarus).
#[tauri::command]
fn home_dir() -> Option<String> {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
}

/// Adresse IP locale du réseau Wi-Fi. Aucun paquet n'est envoyé :
/// la connexion UDP sert seulement à demander au système quelle interface utiliser.
#[tauri::command]
fn get_local_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    socket.local_addr().ok().map(|addr| addr.ip().to_string())
}

/// Génère un QR Code au format SVG, entièrement hors ligne.
#[tauri::command]
fn qr_svg(text: String) -> Result<String, String> {
    use qrcode::types::Color;
    use qrcode::QrCode;

    let code = QrCode::new(text.as_bytes()).map_err(|e| format!("QR Code impossible : {e}"))?;
    let width = code.width();
    let quiet = 4usize;
    let total = width + quiet * 2;
    let mut path = String::new();
    for (i, color) in code.to_colors().iter().enumerate() {
        if matches!(color, Color::Dark) {
            let x = i % width + quiet;
            let y = i / width + quiet;
            path.push_str(&format!("M{x} {y}h1v1h-1z"));
        }
    }
    Ok(format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total} {total}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="{total}" height="{total}" fill="#FFFFFF"/><path d="{path}" fill="#000000"/></svg>"##
    ))
}

/// Liste le contenu d'un dossier : dossiers d'abord, puis ordre alphabétique.
#[tauri::command]
fn list_dir(path: String) -> Result<Vec<DirEntryInfo>, String> {
    let entries = fs::read_dir(&path)
        .map_err(|e| format!("Impossible d'ouvrir {path} : {e}"))?;

    let mut items: Vec<DirEntryInfo> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let meta = entry.metadata().ok()?;
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            Some(DirEntryInfo {
                name: entry.file_name().to_string_lossy().into_owned(),
                path: entry.path().to_string_lossy().into_owned(),
                is_dir: meta.is_dir(),
                size: if meta.is_dir() { 0 } else { meta.len() },
                modified,
            })
        })
        .collect();

    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(items)
}

/// Crée un nouveau dossier `name` dans `parent` (choisi par l'utilisateur) et renvoie son chemin.
#[tauri::command]
fn create_folder(parent: String, name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("nom de dossier vide".to_string());
    }
    if name.chars().any(|c| "\\/:*?\"<>|".contains(c) || c.is_control()) {
        return Err("nom de dossier contenant un caractère interdit".to_string());
    }
    let path = PathBuf::from(&parent).join(name);
    fs::create_dir(&path).map_err(|e| format!("création impossible : {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Supprime un fichier ou un dossier PC, uniquement s'il se trouve strictement sous `root`
/// (le dossier de destination choisi). Les chemins sont canonicalisés : les `..` et les liens
/// symboliques qui sortiraient de `root` sont refusés. Le dossier `root` lui-même n'est jamais supprimé.
#[tauri::command]
fn local_delete(root: String, path: String) -> Result<String, String> {
    let root_real = fs::canonicalize(&root).map_err(|e| format!("dossier de destination introuvable : {e}"))?;
    let target_real = fs::canonicalize(&path).map_err(|e| format!("élément introuvable : {e}"))?;
    if target_real == root_real || !target_real.starts_with(&root_real) {
        return Err("suppression refusée : l'élément n'est pas dans le dossier de destination".to_string());
    }
    let meta = fs::symlink_metadata(&path).map_err(|e| format!("lecture impossible : {e}"))?;
    let result = if meta.file_type().is_symlink() {
        fs::remove_file(&path)
    } else if meta.is_dir() {
        fs::remove_dir_all(&path)
    } else {
        fs::remove_file(&path)
    };
    result.map_err(|e| format!("suppression impossible : {e}"))?;
    Ok("ok".to_string())
}

/// Reconnaît une image d'après ses magic bytes (JPEG, PNG, GIF, WEBP, BMP). None sinon.
fn sniff_image(h: &[u8]) -> Option<&'static str> {
    if h.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if h.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if h.starts_with(b"GIF87a") || h.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if h.len() >= 12 && h.starts_with(b"RIFF") && &h[8..12] == b"WEBP" {
        Some("image/webp")
    } else if h.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}

/// Miniature d'une image PC en base64 (lecture directe, sans protocole d'assets).
/// Le fichier doit être strictement sous `root` (canonicalisé) et faire moins de 25 Mo.
/// Renvoie None si le fichier n'est pas une image prise en charge ou est trop lourd.
#[tauri::command]
async fn local_thumb(root: String, path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, String> {
        const MAX_BYTES: u64 = 25 * 1024 * 1024;
        let root_real = fs::canonicalize(&root).map_err(|e| format!("dossier introuvable : {e}"))?;
        let file_real = fs::canonicalize(&path).map_err(|e| format!("fichier introuvable : {e}"))?;
        if file_real == root_real || !file_real.starts_with(&root_real) {
            return Err("aperçu refusé : fichier hors du dossier de destination".to_string());
        }
        let meta = fs::metadata(&file_real).map_err(|e| format!("lecture impossible : {e}"))?;
        if !meta.is_file() {
            return Ok(None);
        }
        // Type détecté d'après les premiers octets du fichier, et non d'après son nom.
        let mut head = Vec::with_capacity(12);
        {
            use std::io::Read;
            fs::File::open(&file_real)
                .and_then(|f| f.take(12).read_to_end(&mut head))
                .map_err(|e| format!("lecture impossible : {e}"))?;
        }
        let Some(mime) = sniff_image(&head) else {
            return Ok(None);
        };
        if meta.len() > MAX_BYTES {
            return Ok(None);
        }
        let bytes = fs::read(&file_real).map_err(|e| format!("lecture impossible : {e}"))?;
        Ok(Some(format!("data:{mime};base64,{}", wpd::base64_encode(&bytes))))
    })
    .await
    .map_err(|e| format!("opération interrompue : {e}"))?
}

/// Renomme un fichier ou un dossier PC, uniquement s'il se trouve strictement sous `root`.
/// Refuse le dossier `root` lui-même et toute collision avec un élément existant.
#[tauri::command]
fn local_rename(root: String, path: String, new_name: String) -> Result<String, String> {
    let new_name = new_name.trim();
    if new_name.is_empty() {
        return Err("nom vide".to_string());
    }
    if new_name.chars().any(|c| "\\/:*?\"<>|".contains(c) || c.is_control()) {
        return Err("nom contenant un caractère interdit".to_string());
    }
    let root_real = fs::canonicalize(&root).map_err(|e| format!("dossier de destination introuvable : {e}"))?;
    let target_real = fs::canonicalize(&path).map_err(|e| format!("élément introuvable : {e}"))?;
    if target_real == root_real || !target_real.starts_with(&root_real) {
        return Err("renommage refusé : l'élément n'est pas dans le dossier de destination".to_string());
    }
    let parent = target_real.parent().ok_or_else(|| "dossier parent introuvable".to_string())?;
    let dest = parent.join(new_name);
    if fs::symlink_metadata(&dest).is_ok() {
        return Err(format!("« {new_name} » existe déjà à cet endroit"));
    }
    fs::rename(&target_real, &dest).map_err(|e| format!("renommage impossible : {e}"))?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Copie des fichiers et dossiers (récursivement) dans un dossier.
/// Si `only_new` est vrai, un fichier déjà présent avec la même taille est ignoré
/// (sauvegarde intelligente).
#[tauri::command]
async fn copy_files(sources: Vec<String>, dest: String, only_new: bool) -> Result<CopyReport, String> {
    tauri::async_runtime::spawn_blocking(move || copy_batch(sources, dest, only_new))
        .await
        .map_err(|e| format!("Copie interrompue : {e}"))?
}

/// Copie réelle, exécutée hors de l'interface (dans un thread dédié).
fn copy_batch(sources: Vec<String>, dest: String, only_new: bool) -> Result<CopyReport, String> {
    let dest_dir = PathBuf::from(&dest);
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Dossier de destination inaccessible : {e}"))?;

    let mut report = CopyReport {
        copied: Vec::new(),
        skipped: Vec::new(),
        errors: Vec::new(),
    };

    for src in sources {
        let src_path = PathBuf::from(&src);
        let name = match src_path.file_name() {
            Some(n) => n.to_string_lossy().into_owned(),
            None => {
                report.errors.push(format!("{src} : nom invalide"));
                continue;
            }
        };
        let target = dest_dir.join(&name);
        copy_item(&src_path, &target, &name, only_new, &mut report);
    }

    Ok(report)
}

/// Copie un fichier, ou un dossier entier, vers `target`.
fn copy_item(src: &Path, target: &Path, label: &str, only_new: bool, report: &mut CopyReport) {
    if src.is_dir() {
        if let Err(e) = fs::create_dir_all(target) {
            report.errors.push(format!("{label} : {e}"));
            return;
        }
        let entries = match fs::read_dir(src) {
            Ok(entries) => entries,
            Err(e) => {
                report.errors.push(format!("{label} : {e}"));
                return;
            }
        };
        for entry in entries.filter_map(|entry| entry.ok()) {
            let child_name = entry.file_name().to_string_lossy().into_owned();
            let child_label = format!("{label}\\{child_name}");
            copy_item(&entry.path(), &target.join(&child_name), &child_label, only_new, report);
        }
        return;
    }

    if only_new && is_up_to_date(src, target) {
        report.skipped.push(label.to_string());
        return;
    }
    if let Some(parent) = target.parent() {
        if let Err(e) = fs::create_dir_all(parent) {
            report.errors.push(format!("{label} : {e}"));
            return;
        }
    }
    match fs::copy(src, target) {
        Ok(_) => report.copied.push(label.to_string()),
        Err(e) => report.errors.push(format!("{label} : {e}")),
    }
}

/// Vrai si la cible existe déjà avec la même taille que la source.
fn is_up_to_date(src: &Path, dst: &Path) -> bool {
    match (fs::metadata(src), fs::metadata(dst)) {
        (Ok(s), Ok(d)) => s.len() == d.len(),
        _ => false,
    }
}

#[derive(Serialize)]
struct DriveInfo {
    path: String,
    label: String,
}

/// Liste les lecteurs présents (C: à Z:), y compris les clés USB et disques externes.
#[tauri::command]
async fn list_drives() -> Result<Vec<DriveInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        (b'C'..=b'Z')
            .map(|letter| letter as char)
            .filter(|letter| Path::new(&format!("{letter}:\\")).exists())
            .map(|letter| DriveInfo {
                path: format!("{letter}:\\"),
                label: format!("Disque {letter}:"),
            })
            .collect::<Vec<DriveInfo>>()
    })
    .await
    .map_err(|e| format!("Lecture des disques interrompue : {e}"))
}

/// Ouvre un dossier dans l'Explorateur Windows.
#[tauri::command]
fn open_in_explorer(path: String) -> Result<(), String> {
    if !Path::new(&path).is_dir() {
        return Err(format!("dossier introuvable : {path}"));
    }
    std::process::Command::new("explorer.exe")
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("ouverture impossible : {e}"))
}

/// Infos d'une mise à jour disponible, renvoyées à l'interface.
#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    current: String,
    notes: String,
}

/// Vérifie sur GitHub Releases si une version plus récente existe. Ne télécharge rien.
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| format!("mise à jour indisponible : {e}"))?;
    match updater.check().await {
        Ok(Some(update)) => Ok(Some(UpdateInfo {
            version: update.version.clone(),
            current: update.current_version.clone(),
            notes: update.body.clone().unwrap_or_default(),
        })),
        Ok(None) => Ok(None),
        Err(e) => Err(format!("vérification impossible : {e}")),
    }
}

/// Télécharge et installe la mise à jour, émet la progression, puis redémarre l'application.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Emitter;
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| format!("mise à jour indisponible : {e}"))?;
    let update = updater
        .check()
        .await
        .map_err(|e| format!("vérification impossible : {e}"))?
        .ok_or_else(|| "aucune mise à jour à installer".to_string())?;
    let mut downloaded: u64 = 0;
    let progress_app = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let percent = total.map(|t| (downloaded * 100 / t.max(1)) as u32);
                let _ = progress_app.emit("update-progress", percent);
            },
            || {},
        )
        .await
        .map_err(|e| format!("installation impossible : {e}"))?;
    let _ = app.emit("update-progress", Some(100u32));
    app.restart();
}

fn main() {
    // Purge les copies vidéo restées d'un arrêt précédent avant toute lecture.
    wpd::purge_preview_dir();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            home_dir,
            get_local_ip,
            qr_svg,
            list_dir,
            create_folder,
            open_in_explorer,
            copy_files,
            list_drives,
            wpd::usb_status,
            wpd::wpd_list,
            wpd::phone_thumb,
            wpd::phone_export,
            wpd::phone_delete,
            wpd::phone_send,
            wpd::phone_rename,
            local_delete,
            local_rename,
            local_thumb,
            wpd::preview_video_prepare,
            wpd::preview_video_release,
            check_update,
            install_update,
            history::history_add,
            history::history_check,
            history::dest_check,
            autoplay::autoplay_status,
            autoplay::autoplay_set,
            autoplay::autoplay_restore
        ])
        .setup(|app| {
            autoplay::startup(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("erreur au lancement de SimpleTransfert")
        .run(|app, event| {
            // Fermeture de l'application : supprime toute copie vidéo restante
            // et restaure l'exécution automatique Windows.
            if let tauri::RunEvent::Exit = event {
                wpd::purge_preview_dir();
                autoplay::restore_on_exit(app);
            }
        });
}
