# Contrat Backend ↔ Frontend (SimpleTransfert)
- `usb_status()` -> `{ connected: bool, device_id: string, name: string }`
- `wpd_list(device_id, parent_id)` -> `[{ id, name, is_dir, size, mime }]`
- `phone_thumb(device_id, item_id)` -> `base64_string | null`
- `phone_export(device_id, item_id, dest_dir)` -> `ok | err`
- `phone_delete(device_id, item_id)` -> `ok | err`
- `list_drives()` / `list_dir(path)` -> système local PC/USB/SSD
