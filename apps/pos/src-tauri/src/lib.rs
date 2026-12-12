mod archive;
mod attachments;
mod autostart;
mod cloud;
mod backup;
mod db;
mod dev_till;
mod device;
mod diagnostics;
mod discovery;
mod exports;
mod faults;
mod files;
mod health;
mod hook;
mod ids;
mod instance;
mod invoice_mail;
mod log;
mod paths;
mod secret;
mod portal_out;
mod ports;
mod pdf;
mod pdf_html;
mod printing;
mod report_out;
mod restore;
mod shop_copy;
mod support;
mod support_data;
mod sync_client;
mod sync_server;
mod tunnel;
mod updater;
mod vendor_backup;
mod version;
mod web_server;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    /* Before the builder, so that a panic inside `setup()` -- the place most
       likely to meet a broken database -- is written down even though no
       window ever appears. In release there is no console for it to fall out
       of: `main.rs` sets `windows_subsystem = "windows"`, and the only symptom
       of a panic here is an icon that does nothing when it is double-clicked. */
    log::install_panic_hook();

    let mut context = tauri::generate_context!();
    // A dev till copied into `tills/till-N` runs as that till (`dev_till.rs`); a shop's build is untouched.
    dev_till::apply(&mut context);
    /* The window is made in `setup`, once this copy knows it is the one that
       stays (`show_main`). A window made here, before that is known, brings
       up a browser engine that shares its background process with any copy
       already running -- and when that copy was stuck, the new one hung with
       it before it could ask anything (tried 9 Dec, a frozen till 3). */
    for window in context.config_mut().app.windows.iter_mut() {
        window.create = false;
    }
    let updates = updater::configured(&context.config().identifier, &context.config().plugins.0);

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init());
    if updates {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    builder
        .manage(updater::Updates(updates))
        .setup(|app| {
            /* `paths::data_dir` rather than `app_data_dir` directly, because
               it is the one place that knows about `--shop`. This line used to
               reach past it, and a second company started with `--shop` would
               have put its device identity, backups and attachments in its own
               folder while still opening the *first* company's database --
               two sets of books, one file, and no sign anything was wrong
               until the invoice numbers collided.

               A `--shop` that is there and unusable is the one failure here
               with no folder to write anything in. It is carried to the
               screen like any other, and nothing is opened: the alternative
               was opening the original shop's books under a shortcut meant
               for another company. */
            let dir = match paths::data_dir(&app.handle().clone()) {
                Ok(dir) => dir,
                Err(message) => {
                    let kind = if paths::shop_slug().is_err() {
                        db::FailureKind::InvalidShop
                    } else {
                        db::FailureKind::Io
                    };
                    log::write("error", "startup", &message);
                    refuse_to_open(app, kind, message, std::path::Path::new(paths::DB_FILE));
                    return Ok(());
                }
            };
            std::fs::create_dir_all(&dir)?;
            std::fs::create_dir_all(dir.join("backups"))?;
            std::fs::create_dir_all(dir.join("attachments"))?;

            // The first thing that can write anything down, and therefore the
            // first thing done with a folder to write it in.
            log::open(&dir);
            faults::open(&dir, &app.package_info().version.to_string());
            if let Ok(Some(shop)) = paths::shop_slug() {
                log::write("info", "startup", &format!("running shop \"{shop}\""));
            }

            /* Before anything touches the folder. A second copy of ShopOS on
               the same shop used to go on to sweep the work folder and apply
               a staged restore underneath the first. It waits a moment first,
               because a restart overlaps the copy that is exiting. */
            let db_path = dir.join(paths::DB_FILE);
            let held = match instance::hold(&dir, instance::RESTART_GRACE) {
                /* Another copy has this shop open: ask it to come to the front
                   and leave, rather than put up a second window saying so --
                   unless it does not answer, which is a copy stuck with no
                   window, and then the person is asked whether to end it. */
                Err(message) if message == instance::ALREADY_OPEN => {
                    log::write("info", "startup", "already open: asking that copy to show its window");
                    if instance::ask_to_show(&dir, instance::ANSWER_WAIT) {
                        std::process::exit(0);
                    }
                    let Some(pid) = instance::holder(&dir) else {
                        log::write("warn", "startup", "the copy holding this shop did not answer and names no process; leaving it");
                        std::process::exit(0);
                    };
                    log::write("warn", "startup", &format!("the copy holding this shop (process {pid}) did not answer"));
                    if !instance::ask_to_end_stuck() {
                        std::process::exit(0);
                    }
                    if let Err(why) = instance::end_stuck(pid) {
                        log::write("warn", "startup", &format!("could not end the stuck copy: {why}"));
                        instance::say_end_it_by_hand(&why);
                        std::process::exit(0);
                    }
                    log::write("info", "startup", &format!("ended the stuck copy (process {pid}) at the person's say-so"));
                    instance::hold(&dir, instance::RESTART_GRACE)
                }
                other => other,
            };
            match held {
                Ok(held) => {
                    show_main(app);
                    app.manage(instance::Instance(held));
                    instance::watch(app.handle().clone(), dir.clone());
                    autostart::tidy(app.handle());
                }
                Err(message) => {
                    log::write("warn", "startup", &message);
                    refuse_to_open(app, db::FailureKind::Locked, message, &db_path);
                    return Ok(());
                }
            }

            // Order matters here and nowhere else in the program. A staged
            // restore has to be applied while nothing holds a handle on the
            // database, which is true exactly once: now, before Db::open. The
            // sweep goes first so a temp left by a crash cannot break the
            // backup that this session will take.
            paths::sweep_work_dir(&dir);
            let report = restore::apply_pending(&dir);
            /* A restore applied at startup is the single most consequential
               thing this program does to a shop's data, and until now it left
               a message on one screen for one run and no trace at all. */
            if let Some(m) = report.restored.as_ref() {
                log::write("info", "restore", &format!("applied backup {}", m.source));
            }
            if let Some(e) = report.error.as_ref() {
                log::write("error", "restore", e);
            }
            /* A swap that did not finish leaves `shop.db` as something nobody
               has decided is the shop -- or leaves nothing there at all, which
               `Db::open` would have answered with a new, empty database and a
               till open for business on it. Neither opens. The screen offers
               the way back: start again to retry, or cancel the restore. */
            if report.incomplete {
                let message = report
                    .error
                    .clone()
                    .unwrap_or_else(|| "A restore did not finish.".into());
                app.manage(restore::LastRestore(report));
                refuse_to_open(app, db::FailureKind::RestoreIncomplete, message, &db_path);
                return Ok(());
            }

            /* Never `?`. This used to be `Db::open(..)?`, which made a
               database that would not open into a setup that returned `Err`,
               which made Tauri never create a window -- and with
               `windows_subsystem = "windows"` there is no console either. The
               whole symptom was an icon that did nothing when it was
               double-clicked: no message, no log, and no way to reach the
               Restore button that would have fixed it.

               The failure is carried into the app instead, and `App.tsx` asks
               for it before it asks for anything else. */
            let opened = db::Db::open(&db_path);
            match &opened {
                Ok(database) => match database.user_version() {
                    Ok(v) => log::write("info", "startup", &format!("database open, schema {v}")),
                    Err(e) => log::write("warn", "startup", &format!("schema unreadable: {e}")),
                },
                Err(f) => log::write(
                    "error",
                    "startup",
                    &format!("{:?}: {} ({})", f.kind, f.message, f.db_path),
                ),
            }
            if let Ok(database) = &opened {
                database.start_watchdog();
            }
            app.manage(db::DbState(opened));
            app.manage(restore::LastRestore(report));

            // Nothing listens until a shop asks for it. A single-till shop --
            // which is most of them -- never opens a port at all.
            app.manage(sync_server::SyncHost::default());
            app.manage(shop_copy::CopyShelf::default());
            app.manage(web_server::WebHost::default());
            app.manage(tunnel::TunnelHost::default());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            log::log_event,
            db::startup_status,
            diagnostics::diagnostics_bundle,
            faults::faults_ending,
            db::sql_query,
            db::sql_query_values,
            db::sql_execute,
            db::sql_tx_begin,
            db::sql_tx_query,
            db::sql_tx_query_values,
            db::sql_tx_execute,
            db::sql_tx_end,
            db::sql_abandon_tx,
            device::device_identity,
            device::device_set_register,
            device::device_set_setting,
            sync_server::sync_serve_start,
            sync_server::sync_serve_stop,
            sync_server::sync_serve_status,
            sync_server::sync_reply,
            web_server::web_serve_start,
            web_server::web_serve_stop,
            web_server::web_serve_status,
            web_server::web_reply,
            web_server::web_set_status,
            web_server::web_google_keys,
            web_server::web_open_whatsapp,
            tunnel::web_tunnel_start,
            tunnel::web_tunnel_stop,
            tunnel::web_tunnel_status,
            autostart::autostart_get,
            autostart::autostart_set,
            cloud::cloud_ready,
            cloud::cloud_put_text,
            cloud::cloud_put_photo,
            sync_client::sync_request,
            shop_copy::sync_copy_prepare,
            shop_copy::sync_copy_download,
            discovery::sync_look_around,
            printing::list_printers,
            printing::default_printer,
            printing::print_receipt,
            exports::export_file,
            exports::export_pdf,
            report_out::report_deliver,
            report_out::report_outbox,
            report_out::report_outbox_list,
            report_out::report_destinations,
            report_out::report_mail_test,
            report_out::report_health_daily,
            invoice_mail::bill_mail_ready,
            invoice_mail::bill_mail,
            vendor_backup::backup_vendor_ready,
            vendor_backup::backup_to_vendor,
            portal_out::switches_fetch,
            health::health_send,
            backup::backup_list,
            backup::backup_path,
            backup::backup_delete,
            backup::backup_copy,
            backup::backup_write_zip,
            backup::backup_write_safety,
            backup::choose_folder,
            backup::backup_copy_out,
            backup::backup_folder_list,
            backup::backup_folder_leaves_machine,
            backup::backup_folder_delete,
            backup::cloud_folders,
            backup::make_cloud_folder,
            attachments::attachment_store,
            attachments::attachment_read,
            attachments::attachment_delete,
            attachments::attachment_present,
            hook::run_backup_hook,
            restore::restore_inspect,
            restore::restore_begin,
            restore::restore_report,
            restore::restore_abandon,
            restore::copy_install,
            support::support_contact,
            support::support_whatsapp,
            support::start_remote_help,
            support::get_anydesk,
            support_data::support_data_make,
            support_data::support_data_save,
            support_data::support_data_send,
            support_data::support_data_discard,
            support_data::support_data_ready,
            version::app_version,
            version::shops_on_this_machine,
            updater::updates_enabled,
        ])
        .build(context)
        .expect("error while building shopos")
        .run(|app, event| match event {
            // The last window is closing: from here the process has a few
            // seconds to finish, and then it goes whatever is holding it.
            tauri::RunEvent::ExitRequested { .. } => arm_exit_watchdog(),
            // The window closed and the app is stopping as it should.
            tauri::RunEvent::Exit => {
                arm_exit_watchdog();
                tunnel::stop_tunnel(app);
                faults::end_clean();
            }
            _ => {}
        });
}

/// How long a closing ShopOS may take before it is made to go.
const EXIT_GRACE: std::time::Duration = std::time::Duration::from_secs(10);

/// Makes sure a closed ShopOS ends.
///
/// A copy that closed its window but never finished exiting -- a thread that
/// would not let go, a tunnel that would not stop -- went on holding the shop
/// with no window. Every start after that asked it to show itself and left,
/// so the icon did nothing until someone found it in Task Manager (a shop's
/// machine, 9 Dec). Everything written is already in SQLite's journal, which
/// a forced end does not damage, so after a grace the process goes regardless.
fn arm_exit_watchdog() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static ARMED: AtomicBool = AtomicBool::new(false);
    if ARMED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(EXIT_GRACE);
        log::write("warn", "exit", "still running after the window closed; ending it");
        std::process::exit(0);
    });
}

/// Starts the window without a database, carrying why.
///
/// Every command that needs the database then answers `DB_NOT_OPEN` with this
/// message, and `App.tsx` asks `startup_status` first and shows it. The other
/// state is managed too, because a command that asks for state nobody managed
/// panics, and the failure screen still calls a few of them.
/// The window is made and shown here, once this copy knows it is the one that
/// stays. A second copy started while one is open -- Windows restoring apps at
/// sign-in, or a double click -- used to put up an empty window for the few
/// seconds it waited before handing over to the first, which read as a till
/// that opened twice and then closed itself. Since 9 Dec a second copy makes
/// no window at all (see `run`), so a stuck first copy cannot hold it up.
fn show_main(app: &tauri::App) {
    if app.get_webview_window("main").is_none() {
        let made = app
            .config()
            .app
            .windows
            .iter()
            .find(|w| w.label == "main")
            .ok_or_else(|| "no main window in the config".to_string())
            .and_then(|config| {
                tauri::WebviewWindowBuilder::from_config(app.handle(), config)
                    .and_then(|b| b.build())
                    .map_err(|e| e.to_string())
            });
        if let Err(e) = made {
            log::write("error", "startup", &format!("could not make the window: {e}"));
            return;
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
    }
}

fn refuse_to_open(
    app: &mut tauri::App,
    kind: db::FailureKind,
    message: String,
    db_path: &std::path::Path,
) {
    show_main(app);
    app.manage(db::DbState(Err(db::StartupFailure::before_opening(kind, message, db_path))));
    if app.try_state::<restore::LastRestore>().is_none() {
        app.manage(restore::LastRestore(restore::Report::default()));
    }
    app.manage(sync_server::SyncHost::default());
    app.manage(shop_copy::CopyShelf::default());
    app.manage(web_server::WebHost::default());
    app.manage(tunnel::TunnelHost::default());
}
