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
}

/// Un élément d'un dossier du téléphone (contrat : wpd_list).
#[derive(Serialize)]
pub struct WpdItem {
    pub id: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mime: String,
}

/// Au-delà de cette taille, aucun aperçu n'est généré (l'interface affiche une icône).
const THUMB_MAX_BYTES: u64 = 8 * 1024 * 1024;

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
pub async fn phone_thumb(device_id: String, item_id: String) -> Result<Option<String>, String> {
    run(move || imp::thumb(&device_id, &item_id)).await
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
fn base64_encode(data: &[u8]) -> String {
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
    pub fn thumb(_device_id: &str, _item_id: &str) -> Result<Option<String>, String> {
        Err(MESSAGE.to_string())
    }
    pub fn export(_device_id: &str, _item_id: &str, _dest_dir: &str) -> Result<String, String> {
        Err(MESSAGE.to_string())
    }
    pub fn delete(_device_id: &str, _item_id: &str) -> Result<String, String> {
        Err(MESSAGE.to_string())
    }
}

#[cfg(windows)]
mod imp {
    use super::{base64_encode, log, mime_for, UsbStatus, WpdItem, ROOT_ID, THUMB_MAX_BYTES};
    use std::ffi::c_void;
    use std::fs::File;
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use windows::core::{GUID, PCWSTR, PWSTR};
    use windows::Win32::Devices::PortableDevices::*;
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Com::*;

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

    /// Propriétés d'un élément (nom, type, taille).
    fn props(device: &IPortableDevice, item_id: &str) -> Result<WpdItem, String> {
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let properties = unsafe { content.Properties() }.map_err(|e| format!("propriétés inaccessibles : {e}"))?;
        let id = wide(item_id);
        let values = unsafe { properties.GetValues(PCWSTR(id.as_ptr()), None) }
            .map_err(|e| format!("élément introuvable ({item_id}) : {e}"))?;
        let name = unsafe { values.GetStringValue(&WPD_OBJECT_NAME) }
            .map(take)
            .unwrap_or_default();
        let content_type: GUID = unsafe { values.GetGuidValue(&WPD_OBJECT_CONTENT_TYPE) }.unwrap_or_default();
        // Un dossier a le type FOLDER. Les stockages du téléphone (« Espace de stockage interne »)
        // ont le type FUNCTIONAL_OBJECT : ils se parcourent comme des dossiers.
        let is_dir = content_type == WPD_CONTENT_TYPE_FOLDER || content_type == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT;
        let size = unsafe { values.GetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE) }.unwrap_or(0);
        Ok(WpdItem {
            id: item_id.to_string(),
            mime: mime_for(&name, is_dir),
            name,
            is_dir,
            size,
        })
    }

    /// Lit le flux d'un fichier du téléphone par morceaux et transmet chaque morceau à `sink`.
    fn read_object(
        device: &IPortableDevice,
        item_id: &str,
        mut sink: impl FnMut(&[u8]) -> Result<(), String>,
    ) -> Result<(), String> {
        let content = unsafe { device.Content() }.map_err(|e| format!("contenu inaccessible : {e}"))?;
        let resources = unsafe { content.Transfer() }.map_err(|e| format!("transfert WPD indisponible : {e}"))?;
        let id = wide(item_id);
        let mut optimal = 0u32;
        let mut opened: Option<IStream> = None;
        unsafe { resources.GetStream(PCWSTR(id.as_ptr()), &WPD_RESOURCE_DEFAULT, 0, &mut optimal, &mut opened) }
            .map_err(|e| format!("lecture du fichier impossible : {e}"))?;
        let stream = opened.ok_or_else(|| "flux du fichier indisponible".to_string())?;
        let mut chunk = vec![0u8; 256 * 1024];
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
        }
        Ok(())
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

    /// Copie un fichier du téléphone dans `dest_dir`.
    fn copy_file(device: &IPortableDevice, item: &WpdItem, dest_dir: &Path) -> Result<(), String> {
        let target = unique_path(dest_dir, &item.name);
        log(&format!("copie de « {} » vers {}", item.name, target.display()));
        let mut file = File::create(&target).map_err(|e| format!("écriture impossible : {e}"))?;
        let result = read_object(device, &item.id, |chunk| {
            file.write_all(chunk).map_err(|e| format!("écriture interrompue : {e}"))
        });
        if let Err(e) = result {
            let _ = std::fs::remove_file(&target);
            return Err(e);
        }
        log(&format!("copie terminée : « {} »", item.name));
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
        match ids.first() {
            Some(id) => {
                let name = friendly_name(&m, id);
                log(&format!("appareil connecté : {name}"));
                Ok(UsbStatus { connected: true, device_id: id.clone(), name })
            }
            None => Ok(UsbStatus {
                connected: false,
                device_id: String::new(),
                name: String::new(),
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

    pub fn thumb(device_id: &str, item_id: &str) -> Result<Option<String>, String> {
        let _com = Com::start()?;
        let device = open(device_id)?;
        let item = props(&device, item_id)?;
        if item.is_dir || !item.mime.starts_with("image/") || item.size > THUMB_MAX_BYTES {
            return Ok(None);
        }
        let mut bytes: Vec<u8> = Vec::with_capacity(item.size as usize);
        read_object(&device, item_id, |chunk| {
            bytes.extend_from_slice(chunk);
            Ok(())
        })?;
        log(&format!("aperçu de « {} » ({} octets)", item.name, bytes.len()));
        Ok(Some(base64_encode(&bytes)))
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
