//! A copy of every shop's backup, emailed to the vendor.
//!
//! A backup only on the shop's computer is lost with it, and the way off the
//! machine was Google Drive for desktop: install it, sign in, choose a folder.
//! Most shops never did. The shop already sends mail -- bills to customers,
//! the nightly health report to the vendor -- so the backup goes the same way,
//! from the shop's own login to the vendor's address (`SHOPOS_REPORTS_TO`),
//! with nothing to set up at the shop.
//!
//! The database inside is the shop's whole book, customers and all, so it is
//! sealed to the vendor's public key exactly as "send my data to support"
//! seals it (`support_data.rs`): only the vendor's private key, kept off every
//! server, opens it, and a mailbox that is broken into gives away nothing.
//! `tools/support/open.ts` opens it and writes `shop.db`. Unlike a support
//! file nothing is taken out -- it has to restore a working shop.
//!
//! The shop decides: the switch is the shop's setting `backup_to_vendor`,
//! read by the webview before it asks this to send.

use crate::{archive, device, files, paths, report_out, support_data};

/// Gmail takes 25 MB a message, and an attachment grows by a third in transit.
const MOST: usize = 17 * 1024 * 1024;

/// Whether this build can send a backup to the vendor: it carries the vendor's
/// public key and address.
#[tauri::command]
pub fn backup_vendor_ready() -> bool {
    support_data::vendor_key().is_ok() && report_out::vendor_addressed()
}

/// Seals one backup (by its file name in the backups folder) and queues it for
/// the vendor. Answers "sent" or "queued" (the line is down, or the shop has no
/// mail login yet: it goes when it can).
#[tauri::command(async)]
pub fn backup_to_vendor(app: tauri::AppHandle, name: String, shop: String) -> Result<String, String> {
    let vendor = support_data::vendor_key()?;
    if !report_out::vendor_addressed() {
        return Err("This copy of ShopOS has no address to send backups to.".into());
    }
    let dir = paths::backups_dir(&app)?;
    let source = paths::in_backups(&dir, &name)?;
    if !source.exists() {
        return Err(format!("{name} is no longer there"));
    }

    let data = paths::data_dir(&app)?;
    let me = device::identity_of(&data)?;
    let version = app.package_info().version.to_string();
    let manifest = serde_json::json!({
        "format": 1, "kind": "backup", "backup": name, "shop": shop, "deviceId": me.id,
        "device": me.label, "appVersion": version, "anonymised": false,
        "note": format!("Daily backup {name} from {}", me.label),
    });
    let sealed = seal_backup(&source, &data.join("support-out"), &vendor, &manifest)?;
    if sealed.len() > MOST {
        return Err(format!(
            "This shop's backup is {} MB sealed, more than one email carries. It was not sent.",
            sealed.len() / (1024 * 1024)
        ));
    }

    let stem: String = name.trim_end_matches(".zip").chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let who: String = shop.chars().filter(|c| c.is_alphanumeric() || *c == ' ').take(60).collect();
    let subject = format!("ShopOS backup - {} - {} - {stem}", who.trim(), me.label);
    let body = format!(
        "A sealed backup of {}, from {} ({version}).\n\nOpen it with: npx tsx tools/support/open.ts <file>\n",
        who.trim(), me.label,
    );
    report_out::queue_vendor_backup(&app, &subject, &body, &format!("{stem}.sod"), &sealed)
}

/// The database out of a backup archive, packed and sealed as a support file
/// is: `SOD1`, the manifest, the database gzipped, sealed to `vendor`.
pub(crate) fn seal_backup(
    source: &std::path::Path,
    work: &std::path::Path,
    vendor: &[u8; 32],
    manifest: &serde_json::Value,
) -> Result<Vec<u8>, String> {
    std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let db_file = files::Temp(work.join(format!("vendor-{}.db", report_out::stamp())));
    archive::extract_database(source, &db_file.0)?;
    let db = std::fs::read(&db_file.0).map_err(|e| e.to_string())?;
    support_data::seal(&support_data::payload(manifest, &db)?, vendor)
}
