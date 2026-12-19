//! Accès natif aux téléphones via WPD (Windows Portable Devices).
//! Les commandes suivent strictement CONTRACT.md. Chaque opération ouvre l'appareil
//! dans son propre thread COM (STA) et journalise son début, son succès et ses erreurs.

use serde::Serialize;

/// État de la connexion d'un téléphone (contrat : usb_status).
#[derive(Serialize)]
pub struct UsbStatus {
    pub connected: bool,
    pub device_id: String,
    pub name: String,
    /// Vrai pour un iPhone ou un iPad (stockage Apple exposé en WPD, souvent en lecture seule).
    pub apple: bool,
}

/// Un élément d'un dossier du téléphone (contrat : wpd_list).
#[derive(Serialize)]
pub struct WpdItem {
    pub id: String,
    pub name: String,
    /// Nom utilisé pour la copie sur le PC (nom d'origine si WPD_OBJECT_NAME n'a pas d'extension).
    #[serde(skip)]
    pub copy_name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mime: String,
    /// Date normalisée en millisecondes epoch : prise de vue, sinon création, sinon modification.
    /// null si aucune date n'est lisible sur l'appareil.
    pub date: Option<i64>,
}

/// Au-delà de cette taille, aucun aperçu n'est généré (l'interface affiche une icône).
const THUMB_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// Au-delà de cette taille, l'aperçu grand format d'une image n'est pas généré.
const PREVIEW_MAX_BYTES: u64 = 32 * 1024 * 1024;

/// Identifiant WPD de la racine de l'appareil.
const ROOT_ID: &str = "DEVICE";

fn log(message: &str) {
    eprintln!("[wpd] {message}");
}

/// Exécute une opération bloquante hors du thread de l'interface et journalise les erreurs.
async fn run<T, F>(job: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let result = tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| format!("opération interrompue : {e}"))?;
    if let Err(e) = &result {
        log(&format!("erreur : {e}"));
    }
    result
}

/// usb_status() -> { connected, device_id, name }
#[tauri::command]
pub async fn usb_status() -> Result<UsbStatus, String> {
    run(imp::usb_status).await
}

/// wpd_list(device_id, parent_id) -> [{ id, name, is_dir, size, mime }]
/// Un seul niveau à la fois. parent_id vide = racine de l'appareil.
#[tauri::command]
pub async fn wpd_list(device_id: String, parent_id: String) -> Result<Vec<WpdItem>, String> {
    run(move || imp::list(&device_id, &parent_id)).await
}

/// phone_thumb(device_id, item_id) -> base64_string | null
/// Renvoie le contenu d'une image en base64, ou null pour les vidéos, dossiers et fichiers trop lourds.
#[tauri::command]
pub async fn phone_thumb(device_id: String, item_id: String, full: Option<bool>) -> Result<Option<String>, String> {
    // full = true : aperçu grand format (œil). Ignore la mémoire des vignettes en échec.
    let full = full.unwrap_or(false);
    // Pas de journal par appel : les échecs d'aperçu sont regroupés dans imp::thumb.
    tauri::async_runtime::spawn_blocking(move || imp::thumb(&device_id, &item_id, full))
        .await
        .map_err(|e| format!("opération interrompue : {e}"))?
}

/// Dossier temporaire dédié aux copies de lecture (vidéos). Vidé au démarrage et à la fermeture.
pub fn preview_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("simple-transfert-preview")
}

/// Purge le dossier temporaire d'aperçu vidéo. Sans effet si absent. Ne bloque jamais l'application.
pub fn purge_preview_dir() {
    let dir = preview_dir();
    if dir.exists() {
        if let Err(e) = std::fs::remove_dir_all(&dir) {
            log(&format!("nettoyage du dossier temporaire impossible : {e}"));
        }
    }
}

/// preview_video_prepare(device_id, item_id) -> chemin_local
/// Copie temporaire d'une vidéo du téléphone pour la lecture. Le fichier est supprimé par
/// preview_video_release (fermeture de l'aperçu) ou par la purge au démarrage / à la fermeture.
#[tauri::command]
pub async fn preview_video_prepare(device_id: String, item_id: String) -> Result<String, String> {
    run(move || imp::preview_video(&device_id, &item_id)).await
}

/// preview_video_release(path) -> ok | err
/// Supprime la copie temporaire. Seuls les fichiers du dossier d'aperçu sont supprimés.
#[tauri::command]
pub async fn preview_video_release(path: String) -> Result<String, String> {
    let dir = preview_dir();
    let target = std::path::PathBuf::from(&path);
    if !target.starts_with(&dir) {
        return Err("chemin refusé : hors du dossier d'aperçu".to_string());
    }
    match std::fs::remove_file(&target) {
        Ok(()) => Ok("ok".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("ok".to_string()),
        Err(e) => Err(format!("suppression impossible : {e}")),
    }
}

/// phone_export(device_id, item_id, dest_dir) -> ok | err
/// Copie un fichier, ou un dossier entier avec son contenu, dans dest_dir.
#[tauri::command]
pub async fn phone_export(device_id: String, item_id: String, dest_dir: String) -> Result<String, String> {
    run(move || imp::export(&device_id, &item_id, &dest_dir)).await
}

/// phone_delete(device_id, item_id) -> ok | err
/// La confirmation est demandée par l'interface avant cet appel.
#[tauri::command]
pub async fn phone_delete(device_id: String, item_id: String) -> Result<String, String> {
    run(move || imp::delete(&device_id, &item_id)).await
}

/// phone_rename(device_id, item_id, new_name) -> ok | err
/// Renomme un fichier ou un dossier du téléphone. Refus explicite si l'appareil le refuse.
#[tauri::command]
pub async fn phone_rename(device_id: String, item_id: String, new_name: String) -> Result<String, String> {
    run(move || imp::rename(&device_id, &item_id, &new_name)).await
}

/// phone_send(device_id, parent_id, source) -> ok | ignoré | err
/// Envoie un fichier du PC dans le dossier du téléphone ouvert (parent_id vide = racine).
/// « ignoré » : un fichier de même nom et même taille existe déjà dans ce dossier.
/// L'interface appelle la commande une fois par fichier, ce qui donne la progression.
#[tauri::command]
pub async fn phone_send(device_id: String, parent_id: String, source: String) -> Result<String, String> {
    run(move || imp::send(&device_id, &parent_id, &source)).await
}

/// Type MIME déduit de l'extension du fichier.
fn mime_for(name: &str, is_dir: bool) -> String {
    if is_dir {
        return "inode/directory".to_string();
    }
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "3gp" => "video/3gpp",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    };
    mime.to_string()
}

/// Encodage base64 standard (sans dépendance externe).
pub(crate) fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

#[cfg(not(windows))]
mod imp {
    use super::{UsbStatus, WpdItem};

    const MESSAGE: &str = "l'accès au téléphone n'est disponible que sous Windows";

    pub fn usb_status() -> Result<UsbStatus, String> {
        Err(MESSAGE.to_string())
    }
    pub fn list(_device_id: &str, _parent_id: &str) -> Result<Vec<WpdItem>, String> {
        Err(MESSAGE.to_string())
    }
    pub fn thumb(_device_id: &str, _item_id: &str, _full: bool) -> Result<Option<String>, String> {
        Err(MESSAGE.to_string())
    }
    pub fn export(_device_id: &str, _item_id: &str, _dest_dir: &str) -> Result<String, String> {
        Err(MESSAGE.to_string())
    }
    pub fn delete(_device_id: &str, _item_id: &str) -> Result<String, String> {
        Err(MESSAGE.to_string())
    }
    pub fn send(_device_id: &str, _parent_id: &str, _source: &str) -> Result<String, String> {
        Err(MESSAGE.to_string())
    }
    pub fn preview_video(_device_id: &str, _item_id: &str) -> Result<String, String> {
        Err(MESSAGE.to_string())
    }
    pub fn rename(_device_id: &str, _item_id: &str, _new_name: &str) -> Result<String, String> {
        Err(MESSAGE.to_string())
    }
}

#[cfg(windows)]
mod imp {
    use super::{base64_encode, log, mime_for, UsbStatus, WpdItem, PREVIEW_MAX_BYTES, ROOT_ID, THUMB_MAX_BYTES};
    use std::ffi::c_void;
    use std::fs::File;
    use std::io::{Read, Write};
    use std::path::{Path, PathBuf};
    use windows::core::{GUID, PCWSTR, PWSTR};
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::Devices::PortableDevices::*;
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Variant::VT_DATE;
    use windows::Win32::System::Com::*;
    use windows::Win32::System::Com::STGC;

    /// Initialise COM pour le thread courant ; libéré automatiquement à la fin de l'opération.
    struct Com;

    impl Com {
        fn start() -> Result<Com, String> {
            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
                .ok()
                .map_err(|e| format!("COM indisponible : {e}"))?;
            Ok(Com)
        }
    }

    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    /// Chaîne UTF-16 terminée par un zéro, pour les appels WPD.
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Convertit une chaîne allouée par COM en String et libère la mémoire.
    fn take(p: PWSTR) -> String {
        if p.0.is_null() {
            return String::new();
        }
        let text = unsafe { p.to_string() }.unwrap_or_default();
        unsafe { CoTaskMemFree(Some(p.0 as *const c_void)) };
        text
    }

    /// Vrai si l'erreur signale une ressource occupée (0x800700AA, ERROR_BUSY).
    fn is_busy(message: &str) -> bool {
        message.contains("0x800700AA")
    }

    /// Relance une opération tant qu'elle échoue avec « ressource occupée » (2 tentatives espacées).
    fn retry_busy<T>(mut job: impl FnMut() -> Result<T, String>) -> Result<T, String> {
        let mut attempt = 0u64;
        loop {
            match job() {
                Err(e) if attempt < 2 && is_busy(&e) => {
                    attempt += 1;
                    std::thread::sleep(std::time::Duration::from_millis(60 * attempt));
                }
                other => return other,
            }
        }
    }

    /// Convertit une date VT_DATE (jours depuis le 30/12/1899) en millisecondes epoch.
    fn date_prop(values: &IPortableDeviceValues, key: &PROPERTYKEY) -> Option<i64> {
        let pv: PROPVARIANT = unsafe { values.GetValue(key) }.ok()?;
        let vt = unsafe { pv.Anonymous.Anonymous.vt };
        if vt != VT_DATE {
            return None;
        }
        let ole = unsafe { pv.Anonymous.Anonymous.Anonymous.date };
        if !ole.is_finite() || ole <= 0.0 {
            return None;
        }
        Some(((ole - 25569.0) * 86_400_000.0) as i64)
    }

    fn manager() -> Result<IPortableDeviceManager, String> {
        unsafe { CoCreateInstance(&PortableDeviceManager, None, CLSCTX_INPROC_SERVER) }
            .map_err(|e| format!("gestionnaire d'appareils WPD indisponible : {e}"))
    }

    /// Identifiants WPD de tous les appareils portables connectés.
    fn device_ids(m: &IPortableDeviceManager) -> Result<Vec<String>, String> {
        let mut count = 0u32;
        unsafe { m.GetDevices(std::ptr::null_mut(), &mut count) }
            .map_err(|e| format!("liste des appareils impossible : {e}"))?;
        if count == 0 {
            return Ok(Vec::new());
        }
        let mut ids = vec![PWSTR(std::ptr::null_mut()); count as usize];
        unsafe { m.GetDevices(ids.as_mut_ptr(), &mut count) }
            .map_err(|e| format!("liste des appareils impossible : {e}"))?;
        Ok(ids
            .into_iter()
            .take(count as usize)
            .map(take)
            .filter(|s| !s.is_empty())
            .collect())
    }

    /// Nom lisible de l'appareil (ex. « Redmi Note 9 Pro »).
    fn friendly_name(m: &IPortableDeviceManager, device_id: &str) -> String {
        let id = wide(device_id);
        let mut len = 0u32;
        let probe = unsafe {
            m.GetDeviceFriendlyName(PCWSTR(id.as_ptr()), PWSTR(std::ptr::null_mut()), &mut len)
        };
        if probe.is_err() || len == 0 {
            return String::new();
        }
        let mut buf = vec![0u16; len as usize];
        let read = unsafe { m.GetDeviceFriendlyName(PCWSTR(id.as_ptr()), PWSTR(buf.as_mut_ptr()), &mut len) };
        if read.is_err() {
            return String::new();
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    /// Vrai pour un iPhone ou un iPad (le nom WPD contient « Apple », « iPhone » ou « iPad »).
    fn is_apple(name: &str) -> bool {
        let n = name.to_ascii_lowercase();
        n.contains("apple") || n.contains("iphone") || n.contains("ipad")
    }

    /// Ouvre une session avec l'appareil. Échoue proprement si le téléphone est verrouillé
    /// ou si le mode « Transfert de fichiers » n'est pas actif.
    fn open(device_id: &str) -> Result<IPortableDevice, String> {
        let device: IPortableDevice = unsafe { CoCreateInstance(&PortableDevice, None, CLSCTX_INPROC_SERVER) }
            .map_err(|e| format!("objet appareil WPD indisponible : {e}"))?;
        let values: IPortableDeviceValues =
            unsafe { CoCreateInstance(&PortableDeviceValues, None, CLSCTX_INPROC_SERVER) }
                .map_err(|e| format!("paramètres WPD indisponibles : {e}"))?;
        let client = wide("SimpleTransfert");
        unsafe { values.SetStringValue(&WPD_CLIENT_NAME, PCWSTR(client.as_ptr())) }
            .map_err(|e| format!("paramètres WPD refusés : {e}"))?;
        let id = wide(device_id);
        unsafe { device.Open(PCWSTR(id.as_ptr()), &values) }.map_err(|e| {
            format!("téléphone inaccessible : déverrouillez-le et choisissez « Transfert de fichiers » ({e})")
        })?;
        Ok(device)
    }

    /// Propriétés d'un élément (nom, type, taille, date).
    fn props(device: &IPortableDevice, item_id: &str) -> Result<WpdItem, String> {
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let properties = unsafe { content.Properties() }.map_err(|e| format!("propriétés inaccessibles : {e}"))?;
        let id = wide(item_id);
        let values = unsafe { properties.GetValues(PCWSTR(id.as_ptr()), None) }
            .map_err(|e| format!("élément introuvable ({item_id}) : {e}"))?;
        let name = unsafe { values.GetStringValue(&WPD_OBJECT_NAME) }
            .map(take)
            .unwrap_or_default();
        // Certains appareils n'exposent pas l'extension dans WPD_OBJECT_NAME : le nom d'origine la fournit.
        let original = unsafe { values.GetStringValue(&WPD_OBJECT_ORIGINAL_FILE_NAME) }
            .map(take)
            .unwrap_or_default();
        let type_name = if Path::new(&name).extension().is_some() || original.is_empty() {
            name.clone()
        } else {
            original.clone()
        };
        // Nom de copie : WPD_OBJECT_ORIGINAL_FILE_NAME en priorité, s'il a une extension.
        let copy_name = if !original.is_empty() && Path::new(&original).extension().is_some() {
            original.clone()
        } else {
            name.clone()
        };
        let content_type: GUID = unsafe { values.GetGuidValue(&WPD_OBJECT_CONTENT_TYPE) }.unwrap_or_default();
        // Un dossier a le type FOLDER. Les stockages du téléphone (« Espace de stockage interne »)
        // ont le type FUNCTIONAL_OBJECT : ils se parcourent comme des dossiers.
        let is_dir = content_type == WPD_CONTENT_TYPE_FOLDER || content_type == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT;
        let size = unsafe { values.GetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE) }.unwrap_or(0);
        let date = date_prop(&values, &WPD_OBJECT_DATE_AUTHORED)
            .or_else(|| date_prop(&values, &WPD_OBJECT_DATE_CREATED))
            .or_else(|| date_prop(&values, &WPD_OBJECT_DATE_MODIFIED));
        Ok(WpdItem {
            id: item_id.to_string(),
            mime: mime_for(&type_name, is_dir),
            name,
            copy_name,
            is_dir,
            size,
            date,
        })
    }

    /// Lit le flux par défaut (fichier complet) d'un élément, par morceaux.
    fn read_object(
        device: &IPortableDevice,
        item_id: &str,
        sink: impl FnMut(&[u8]) -> Result<(), String>,
    ) -> Result<u64, String> {
        read_resource(device, item_id, &WPD_RESOURCE_DEFAULT, sink)
    }

    /// Lit une ressource donnée d'un élément (fichier complet ou miniature), par morceaux.
    fn read_resource(
        device: &IPortableDevice,
        item_id: &str,
        key: &PROPERTYKEY,
        mut sink: impl FnMut(&[u8]) -> Result<(), String>,
    ) -> Result<u64, String> {
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let resources = unsafe { content.Transfer() }.map_err(|e| format!("transfert WPD indisponible : {e}"))?;
        let id = wide(item_id);
        let mut optimal = 0u32;
        let mut opened: Option<IStream> = None;
        unsafe { resources.GetStream(PCWSTR(id.as_ptr()), key, 0, &mut optimal, &mut opened) }
            .map_err(|e| format!("lecture du fichier impossible : {e}"))?;
        let stream = opened.ok_or_else(|| "flux du fichier indisponible".to_string())?;
        let mut chunk = vec![0u8; 256 * 1024];
        let mut total = 0u64;
        loop {
            let mut read = 0u32;
            let hr = unsafe { stream.Read(chunk.as_mut_ptr() as *mut c_void, chunk.len() as u32, Some(&mut read)) };
            if hr.is_err() {
                return Err(format!("lecture interrompue : {hr:?}"));
            }
            if read == 0 {
                break;
            }
            sink(&chunk[..read as usize])?;
            total += read as u64;
        }
        // Nombre d'octets réellement lus : sert à détecter un flux incomplet.
        Ok(total)
    }

    /// Chemin libre dans `dir` : ajoute « (2) », « (3)… » si le nom existe déjà.
    fn unique_path(dir: &Path, name: &str) -> PathBuf {
        let first = dir.join(name);
        if !first.exists() {
            return first;
        }
        let path = Path::new(name);
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name).to_string();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|e| format!(".{e}"))
            .unwrap_or_default();
        let mut n = 2u32;
        loop {
            let candidate = dir.join(format!("{stem} ({n}){ext}"));
            if !candidate.exists() {
                return candidate;
            }
            n += 1;
        }
    }

    /// Enfants directs d'un dossier ou d'un stockage, triés (dossiers d'abord, puis par nom).
    fn read_children(device: &IPortableDevice, parent: &str) -> Result<Vec<WpdItem>, String> {
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let parent_wide = wide(parent);
        let enumerator = unsafe { content.EnumObjects(0, PCWSTR(parent_wide.as_ptr()), None) }
            .map_err(|e| format!("lecture du dossier impossible : {e}"))?;

        let mut ids: Vec<String> = Vec::new();
        loop {
            let mut batch = [PWSTR(std::ptr::null_mut()); 32];
            let mut fetched = 0u32;
            let hr = unsafe { enumerator.Next(&mut batch[..], &mut fetched) };
            if hr.is_err() {
                return Err(format!("lecture du dossier interrompue : {hr:?}"));
            }
            if fetched == 0 {
                break;
            }
            for p in batch.iter().take(fetched as usize) {
                ids.push(take(*p));
            }
        }

        let mut items = Vec::with_capacity(ids.len());
        for id in ids.iter().filter(|s| !s.is_empty()) {
            match props(device, id) {
                Ok(item) => items.push(item),
                Err(e) => log(&format!("élément ignoré ({id}) : {e}")),
            }
        }
        items.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(items)
    }

    /// Type d'image d'après les octets d'en-tête (JPEG, PNG, GIF, WEBP, BMP).
    fn sniff_image(h: &[u8]) -> Option<&'static str> {
        if h.starts_with(&[0xFF, 0xD8, 0xFF]) {
            Some("jpg")
        } else if h.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
            Some("png")
        } else if h.starts_with(b"GIF87a") || h.starts_with(b"GIF89a") {
            Some("gif")
        } else if h.len() >= 12 && &h[0..4] == b"RIFF" && &h[8..12] == b"WEBP" {
            Some("webp")
        } else if h.starts_with(b"BM") {
            Some("bmp")
        } else if h.len() >= 12
            && &h[4..8] == b"ftyp"
            && [b"heic", b"heix", b"mif1", b"heim", b"heis", b"hevc"].iter().any(|b| &h[8..12] == *b)
        {
            // HEIC/HEIF (photos d'iPhone) : boîte ftyp avec une marque heic, heix, mif1…
            Some("heic")
        } else {
            None
        }
    }

    /// Nom final : garde l'extension d'origine ; si elle manque, la déduit des premiers octets.
    fn name_with_extension(name: &str, head: &[u8]) -> String {
        if Path::new(name).extension().is_some() {
            return name.to_string();
        }
        match sniff_image(head) {
            Some(ext) => format!("{name}.{ext}"),
            None => name.to_string(),
        }
    }

    /// Crée le fichier de destination, avec un nom libre et une extension cohérente.
    fn create_target(dest_dir: &Path, name: &str, head: &[u8]) -> Result<(File, PathBuf), String> {
        let target = unique_path(dest_dir, &name_with_extension(name, head));
        let file = File::create(&target).map_err(|e| format!("écriture impossible : {e}"))?;
        log(&format!("copie de « {name} » vers {}", target.display()));
        Ok((file, target))
    }

    /// Copie un fichier du téléphone dans `dest_dir`.
    fn copy_file(device: &IPortableDevice, item: &WpdItem, dest_dir: &Path) -> Result<(), String> {
        // Le fichier est créé au premier morceau reçu : ses octets d'en-tête servent à fixer l'extension.
        let mut created: Option<(File, PathBuf)> = None;
        let result = read_object(device, &item.id, |chunk| {
            if created.is_none() {
                created = Some(create_target(dest_dir, &item.copy_name, chunk)?);
            }
            let (file, _) = created.as_mut().ok_or_else(|| "fichier non créé".to_string())?;
            file.write_all(chunk).map_err(|e| format!("écriture interrompue : {e}"))
        });
        let written = match result {
            Ok(n) => n,
            Err(e) => {
                if let Some((_, path)) = &created {
                    let _ = std::fs::remove_file(path);
                }
                return Err(e);
            }
        };
        // Fichier vide : aucun morceau reçu, il est tout de même créé.
        let target = match created {
            Some((_, path)) => path,
            None => create_target(dest_dir, &item.copy_name, &[])?.1,
        };
        // Flux incomplet : le fichier copié doit avoir la taille annoncée par le téléphone.
        if item.size > 0 && written != item.size {
            let _ = std::fs::remove_file(&target);
            return Err(format!(
                "copie incomplète de « {} » : {written} octet(s) reçus sur {} attendus, fichier supprimé",
                item.name, item.size
            ));
        }
        log(&format!("copie terminée : « {} » ({written} octets)", item.name));
        Ok(())
    }

    /// Copie un fichier, ou un dossier entier récursivement, dans `dest_dir`.
    /// Une erreur sur un élément est journalisée et comptée, puis la copie continue.
    fn copy_tree(device: &IPortableDevice, item: &WpdItem, dest_dir: &Path, failed: &mut u32) {
        if item.is_dir {
            let target = unique_path(dest_dir, &item.name);
            if let Err(e) = std::fs::create_dir_all(&target) {
                log(&format!("dossier impossible « {} » : {e}", item.name));
                *failed += 1;
                return;
            }
            log(&format!("dossier « {} » créé dans la destination", item.name));
            match read_children(device, &item.id) {
                Ok(children) => {
                    for child in &children {
                        copy_tree(device, child, &target, failed);
                    }
                }
                Err(e) => {
                    log(&format!("lecture de « {} » impossible : {e}", item.name));
                    *failed += 1;
                }
            }
        } else if let Err(e) = copy_file(device, item, dest_dir) {
            log(&format!("« {} » : {e}", item.name));
            *failed += 1;
        }
    }

    pub fn usb_status() -> Result<UsbStatus, String> {
        let _com = Com::start()?;
        let m = manager()?;
        let ids = device_ids(&m)?;
        // Plusieurs appareils WPD (caméra, autre téléphone…) : un iPhone/iPad est préféré, sinon le premier.
        let mut chosen: Option<(String, String)> = None;
        for id in &ids {
            let name = friendly_name(&m, id);
            if is_apple(&name) {
                chosen = Some((id.clone(), name));
                break;
            }
            if chosen.is_none() {
                chosen = Some((id.clone(), name));
            }
        }
        match chosen {
            Some((id, name)) => {
                let apple = is_apple(&name);
                log(&format!("appareil connecté : {name}{}", if apple { " (Apple : écriture souvent refusée)" } else { "" }));
                Ok(UsbStatus { connected: true, device_id: id, name, apple })
            }
            None => Ok(UsbStatus {
                connected: false,
                device_id: String::new(),
                name: String::new(),
                apple: false,
            }),
        }
    }

    pub fn list(device_id: &str, parent_id: &str) -> Result<Vec<WpdItem>, String> {
        let _com = Com::start()?;
        let parent = if parent_id.trim().is_empty() { ROOT_ID } else { parent_id };
        log(&format!("lecture du dossier « {parent} »"));
        let device = open(device_id).map_err(|e| format!("dossier « {parent} » : {e}"))?;
        let items = read_children(&device, parent).map_err(|e| format!("dossier « {parent} » : {e}"))?;
        log(&format!("{} élément(s) dans « {parent} »", items.len()));
        Ok(items)
    }

    /// Aperçu d'une image.
    /// - Cache disque dans %TEMP%\simple-transfert-thumbs, clé = appareil + id + taille + date.
    /// - Mémoire de session : un élément en échec n'est plus retenté (icône de repli).
    /// - Réessai court sur « ressource occupée » (0x800700AA).
    pub fn thumb(device_id: &str, item_id: &str, full: bool) -> Result<Option<String>, String> {
        if !full {
            if let Some(reason) = failed_reason(device_id, item_id) {
                return Err(reason);
            }
        }
        match retry_busy(|| thumb_once(device_id, item_id, full)) {
            Ok(value) => Ok(value),
            Err(e) => {
                if !full {
                    remember_failure(device_id, item_id, &e);
                }
                Err(e)
            }
        }
    }

    fn thumb_once(device_id: &str, item_id: &str, full: bool) -> Result<Option<String>, String> {
        let _com = Com::start()?;
        let device = open(device_id)?;
        let item = props(&device, item_id)?;
        if item.is_dir {
            return Ok(None);
        }
        let video = item.mime.starts_with("video/");
        let limit = if full { PREVIEW_MAX_BYTES } else { THUMB_MAX_BYTES };
        if !video && (!item.mime.starts_with("image/") || item.size > limit) {
            return Ok(None);
        }
        let key = cache_key(device_id, &item);
        if let Some(cached) = cache_read(&key) {
            return Ok(Some(cached));
        }
        let mut bytes: Vec<u8> = Vec::new();
        if video {
            // Miniature fournie par le téléphone (WPD_RESOURCE_THUMBNAIL) : le fichier vidéo
            // complet n'est jamais copié. Pas de miniature disponible : repli côté interface.
            read_resource(&device, item_id, &WPD_RESOURCE_THUMBNAIL, |chunk| {
                if bytes.len() < THUMB_MAX_BYTES as usize {
                    bytes.extend_from_slice(chunk);
                }
                Ok(())
            })?;
            if bytes.is_empty() {
                return Ok(None);
            }
        } else {
            bytes.reserve(item.size as usize);
            read_object(&device, item_id, |chunk| {
                bytes.extend_from_slice(chunk);
                Ok(())
            })?;
        }
        let encoded = base64_encode(&bytes);
        cache_write(&key, &encoded);
        Ok(Some(encoded))
    }

    // ---------- Cache disque des aperçus ----------

    fn cache_dir() -> PathBuf {
        std::env::temp_dir().join("simple-transfert-thumbs")
    }

    /// Clé stable et unique : identifiant d'appareil, identifiant WPD, taille et date de l'élément.
    /// Si le fichier change sur le téléphone (taille ou date), la clé change aussi.
    fn cache_key(device_id: &str, item: &WpdItem) -> String {
        let raw = format!("{device_id}|{}|{}|{}", item.id, item.size, item.date.unwrap_or(0));
        // Hachage FNV-1a 64 bits : suffisant pour un nom de fichier de cache.
        let mut hash: u64 = 0xcbf29ce484222325;
        for b in raw.bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        format!("{hash:016x}.b64")
    }

    fn cache_read(key: &str) -> Option<String> {
        std::fs::read_to_string(cache_dir().join(key)).ok()
    }

    fn cache_write(key: &str, encoded: &str) {
        let dir = cache_dir();
        if std::fs::create_dir_all(&dir).is_ok() {
            if let Err(e) = std::fs::write(dir.join(key), encoded) {
                log(&format!("cache d'aperçu non écrit : {e}"));
            }
        }
    }

    // ---------- Mémoire de session des échecs d'aperçu ----------

    fn failures() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
        static FAILURES: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
            std::sync::OnceLock::new();
        FAILURES.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
    }

    fn failed_reason(device_id: &str, item_id: &str) -> Option<String> {
        let map = failures().lock().ok()?;
        map.get(&format!("{device_id}|{item_id}")).cloned()
    }

    /// Mémorise l'échec. Le journal ne reçoit qu'une fois la cause de chaque élément (pas de répétition).
    fn remember_failure(device_id: &str, item_id: &str, reason: &str) {
        if let Ok(mut map) = failures().lock() {
            let key = format!("{device_id}|{item_id}");
            if !map.contains_key(&key) {
                map.insert(key, reason.to_string());
                // Une ligne par cause et par session, pas une ligne par fichier.
                let cause = reason.split(" (").next().unwrap_or(reason).to_string();
                static SEEN: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
                    std::sync::OnceLock::new();
                let seen = SEEN.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()));
                if let Ok(mut seen) = seen.lock() {
                    if seen.insert(cause.clone()) {
                        log(&format!("aperçu indisponible ({cause}) : icône de repli affichée, nouvelles occurrences non journalisées"));
                    }
                }
            }
        }
    }

    pub fn export(device_id: &str, item_id: &str, dest_dir: &str) -> Result<String, String> {
        let _com = Com::start()?;
        let device = open(device_id)?;
        let item = props(&device, item_id)?;
        let dir = PathBuf::from(dest_dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("dossier de destination inaccessible : {e}"))?;
        log(&format!("export de « {} » vers {}", item.name, dir.display()));
        let mut failed = 0u32;
        copy_tree(&device, &item, &dir, &mut failed);
        if failed > 0 {
            return Err(format!("{failed} élément(s) n'ont pas pu être copiés (voir le journal)"));
        }
        log(&format!("export terminé : « {} »", item.name));
        Ok("ok".to_string())
    }

    /// Copie temporaire d'une vidéo du téléphone dans %TEMP%\simple-transfert-preview.
    /// Renvoie le chemin local. Aucun cache : le fichier est supprimé à la fermeture de l'aperçu.
    pub fn preview_video(device_id: &str, item_id: &str) -> Result<String, String> {
        let _com = Com::start()?;
        let device = open(device_id)?;
        let item = props(&device, item_id)?;
        if item.is_dir {
            return Err("un dossier ne peut pas être lu comme vidéo".to_string());
        }
        let dir = super::preview_dir();
        std::fs::create_dir_all(&dir).map_err(|e| format!("dossier temporaire inaccessible : {e}"))?;
        // Nom unique : évite les collisions entre deux lectures successives.
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let safe: String = item.name.chars().map(|c| if c.is_alphanumeric() || c == '.' || c == '-' { c } else { '_' }).collect();
        let path = dir.join(format!("{stamp}-{safe}"));
        let mut file = File::create(&path).map_err(|e| format!("copie temporaire impossible : {e}"))?;
        let result = read_object(&device, item_id, |chunk| {
            file.write_all(chunk).map_err(|e| format!("écriture temporaire : {e}"))
        });
        if let Err(e) = result {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(e);
        }
        Ok(path.to_string_lossy().to_string())
    }

    /// Envoie un fichier du PC vers le dossier `parent_id` du téléphone, par blocs.
    /// Statut : « ok », « ignoré » (même nom et même taille déjà présents) ou erreur COM explicite.
    pub fn send(device_id: &str, parent_id: &str, source: &str) -> Result<String, String> {
        let _com = Com::start()?;
        let src = PathBuf::from(source);
        let meta = std::fs::metadata(&src).map_err(|e| format!("fichier source illisible : {e}"))?;
        let name = src
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "nom de fichier invalide".to_string())?
            .to_string();
        if meta.is_dir() {
            log(&format!("envoi ignoré (dossier non pris en charge) : « {name} »"));
            return Err(format!("« {name} » est un dossier : l'envoi de dossiers n'est pas pris en charge"));
        }
        let size = meta.len();
        let parent = if parent_id.trim().is_empty() { ROOT_ID } else { parent_id };
        let device = open(device_id).map_err(|e| format!("envoi de « {name} » : {e}"))?;

        // La racine de l'appareil n'accepte pas de fichiers : il faut un dossier ouvert.
        if parent == ROOT_ID {
            return Err(format!(
                "envoi de « {name} » refusé : ouvrez un dossier du téléphone (la racine n'accepte pas de fichiers) — chemin cible WPD : racine de l'appareil"
            ));
        }
        let parent_item = props(&device, parent)
            .map_err(|e| format!("envoi de « {name} » : dossier cible illisible ({e})"))?;
        if !parent_item.is_dir {
            return Err(format!("envoi de « {name} » refusé : la cible n'est pas un dossier — chemin cible WPD : {}", parent_item.name));
        }
        let cible = format!("{} / {name}", parent_item.name);
        let fail = |m: String| format!("{m} — chemin cible WPD : {cible}");

        // Un fichier de même nom bloquerait l'écriture : même taille = déjà présent, sinon erreur explicite.
        let siblings = read_children(&device, parent).map_err(|e| fail(format!("envoi de « {name} » : {e}")))?;
        if let Some(existing) = siblings.iter().find(|s| !s.is_dir && s.name == name) {
            if existing.size == size {
                log(&format!("ignoré (déjà présent sur le téléphone) : « {name} »"));
                return Ok("ignoré".to_string());
            }
            return Err(fail(format!(
                "« {name} » existe déjà sur le téléphone avec une autre taille ({} o contre {size} o sur le PC)",
                existing.size
            )));
        }

        log(&format!("envoi de « {name} » ({size} octets) vers « {cible} »"));
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let values: IPortableDeviceValues =
            unsafe { CoCreateInstance(&PortableDeviceValues, None, CLSCTX_INPROC_SERVER) }
                .map_err(|e| format!("paramètres d'envoi indisponibles : {e}"))?;
        let parent_w = wide(parent);
        let name_w = wide(&name);
        unsafe { values.SetStringValue(&WPD_OBJECT_PARENT_ID, PCWSTR(parent_w.as_ptr())) }
            .map_err(|e| format!("paramètres d'envoi refusés : {e}"))?;
        unsafe { values.SetStringValue(&WPD_OBJECT_NAME, PCWSTR(name_w.as_ptr())) }
            .map_err(|e| format!("paramètres d'envoi refusés : {e}"))?;
        unsafe { values.SetGuidValue(&WPD_OBJECT_CONTENT_TYPE, &WPD_CONTENT_TYPE_GENERIC_FILE) }
            .map_err(|e| format!("paramètres d'envoi refusés : {e}"))?;
        unsafe { values.SetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE, size) }
            .map_err(|e| format!("paramètres d'envoi refusés : {e}"))?;

        let mut optimal = 0u32;
        let mut stream: Option<IStream> = None;
        let mut cookie = PWSTR(std::ptr::null_mut());
        let created = unsafe { content.CreateObjectWithPropertiesAndData(&values, &mut stream, &mut optimal, &mut cookie) };
        if let Err(e) = &created {
            // 0x80070050 (« Le fichier existe ») : un élément de même nom est déjà présent. Ignoré, le lot continue.
            if e.code().0 as u32 == 0x8007_0050 {
                log(&format!("ignoré (nom déjà utilisé sur le téléphone) : « {name} »"));
                return Ok("ignoré".to_string());
            }
            // 0x80070005 (accès refusé) : iPhone/iPad en lecture seule sous WPD, ou dossier protégé.
            if e.code().0 as u32 == 0x8007_0005 {
                return Err(fail(format!("« {name} » refusé : l'appareil n'autorise pas l'écriture ici (iPhone/iPad en lecture seule sous Windows, ou dossier protégé)")));
            }
        }
        created.map_err(|e| fail(format!("création de « {name} » refusée par le téléphone : {e}")))?;
        take(cookie);
        let stream = stream.ok_or_else(|| fail(format!("flux d'écriture indisponible pour « {name} »")))?;

        let mut file = File::open(&src).map_err(|e| fail(format!("lecture de « {name} » impossible : {e}")))?;
        let mut buffer = vec![0u8; (optimal as usize).clamp(64 * 1024, 1024 * 1024)];
        let mut sent: u64 = 0;
        loop {
            let n = file
                .read(&mut buffer)
                .map_err(|e| fail(format!("lecture de « {name} » interrompue : {e}")))?;
            if n == 0 {
                break;
            }
            let mut written = 0u32;
            let hr = unsafe { stream.Write(buffer.as_ptr() as *const c_void, n as u32, Some(&mut written)) };
            if hr.is_err() || written as usize != n {
                // Flux fermé avant la fin : on le libère, puis on signale l'échec.
                drop(stream);
                return Err(fail(format!(
                    "écriture interrompue pour « {name} » ({sent} octets sur {size}) : {hr:?}"
                )));
            }
            sent += n as u64;
        }
        if sent != size {
            drop(stream);
            return Err(fail(format!("flux incomplet pour « {name} » : {sent} octets sur {size}")));
        }
        let commit = unsafe { stream.Commit(STGC(0)) };
        // Libération explicite du flux après validation.
        drop(stream);
        commit.map_err(|e| fail(format!("validation de « {name} » refusée : {e}")))?;
        log(&format!("envoyé : « {name} » ({sent} octets) vers « {cible} »"));
        Ok("ok".to_string())
    }

    /// Renomme un élément du téléphone (WPD_OBJECT_NAME). Refus explicite si l'appareil le refuse.
    pub fn rename(device_id: &str, item_id: &str, new_name: &str) -> Result<String, String> {
        let _com = Com::start()?;
        let new_name = new_name.trim();
        if new_name.is_empty() || new_name.chars().any(|c| "\\/:*?\"<>|".contains(c) || c.is_control()) {
            return Err("nom refusé : vide ou contenant un caractère interdit".to_string());
        }
        let device = open(device_id)?;
        let item = props(&device, item_id)?;
        if item.name == new_name {
            return Ok("ok".to_string());
        }
        // Collision : un élément de même nom dans le même dossier bloquerait le renommage.
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let parent_id = read_parent_id(&device, item_id)?;
        let siblings = read_children(&device, &parent_id)?;
        if siblings.iter().any(|s| s.name == new_name && s.id != item_id) {
            return Err(format!("« {new_name} » existe déjà sur le téléphone à cet endroit"));
        }
        let properties = unsafe { content.Properties() }.map_err(|e| format!("propriétés inaccessibles : {e}"))?;
        let values: IPortableDeviceValues =
            unsafe { CoCreateInstance(&PortableDeviceValues, None, CLSCTX_INPROC_SERVER) }
                .map_err(|e| format!("paramètres de renommage indisponibles : {e}"))?;
        let id_w = wide(item_id);
        let name_w = wide(new_name);
        unsafe { values.SetStringValue(&WPD_OBJECT_ID, PCWSTR(id_w.as_ptr())) }
            .map_err(|e| format!("paramètres de renommage refusés : {e}"))?;
        unsafe { values.SetStringValue(&WPD_OBJECT_NAME, PCWSTR(name_w.as_ptr())) }
            .map_err(|e| format!("paramètres de renommage refusés : {e}"))?;
        // SetValues renvoie les valeurs réellement acceptées : un nom refusé ne doit pas passer pour un succès.
        let accepted = unsafe { properties.SetValues(PCWSTR(id_w.as_ptr()), &values) }
            .map_err(|e| format!("renommage refusé par le téléphone : {e}"))?;
        let applied = unsafe { accepted.GetStringValue(&WPD_OBJECT_NAME) }.map(take).unwrap_or_default();
        if applied != new_name {
            return Err(format!("renommage refusé par le téléphone (nom retenu : « {applied} »)"));
        }
        log(&format!("renommé sur le téléphone : « {} » → « {new_name} »", item.name));
        Ok("ok".to_string())
    }

    /// Identifiant du dossier parent d'un élément (WPD_OBJECT_PARENT_ID).
    fn read_parent_id(device: &IPortableDevice, item_id: &str) -> Result<String, String> {
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let properties = unsafe { content.Properties() }.map_err(|e| format!("propriétés inaccessibles : {e}"))?;
        let id = wide(item_id);
        let values = unsafe { properties.GetValues(PCWSTR(id.as_ptr()), None) }
            .map_err(|e| format!("élément introuvable ({item_id}) : {e}"))?;
        let parent = unsafe { values.GetStringValue(&WPD_OBJECT_PARENT_ID) }
            .map(take)
            .unwrap_or_default();
        if parent.is_empty() {
            return Ok(ROOT_ID.to_string());
        }
        Ok(parent)
    }

    pub fn delete(device_id: &str, item_id: &str) -> Result<String, String> {
        let _com = Com::start()?;
        let device = open(device_id)?;
        let item = props(&device, item_id)?;
        let collection: IPortableDevicePropVariantCollection =
            unsafe { CoCreateInstance(&PortableDevicePropVariantCollection, None, CLSCTX_INPROC_SERVER) }
                .map_err(|e| format!("liste de suppression indisponible : {e}"))?;
        let value = PROPVARIANT::from(item_id);
        unsafe { collection.Add(&value) }.map_err(|e| format!("préparation de la suppression impossible : {e}"))?;
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        unsafe { content.Delete(0, &collection, std::ptr::null_mut()) }
            .map_err(|e| format!("suppression refusée par le téléphone : {e}"))?;
        if props(&device, item_id).is_ok() {
            return Err(format!("« {} » est toujours présent sur le téléphone", item.name));
        }
        log(&format!("supprimé du téléphone : « {} »", item.name));
        Ok("ok".to_string())
    }
}
