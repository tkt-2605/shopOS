/// One copy of ShopOS per shop folder.
///
/// Nothing stopped a second one before. A shopkeeper who double-clicks twice
/// -- which is most of them, on a slow machine -- got two windows on one
/// database, and the second one did everything the first had already done at
/// startup: swept the work folder out from under a backup the first was
/// writing, and applied any staged restore by renaming the database the first
/// one had open. On Windows the rename usually fails, and "usually" is the
/// wrong word to have anywhere near a shop's books.
///
/// The guard is a file in the data folder opened with no sharing at all, held
/// for the life of the process. Windows releases it when the process ends,
/// however it ends, so a crash cannot leave a stale lock behind the way a pid
/// file would. Per data folder rather than per machine, because two companies
/// on one machine are two folders and are meant to run side by side.
///
/// ## Why it waits before refusing
///
/// A restart is the one time two copies overlap on purpose. `restore_begin`
/// and the updater both restart the app, and Tauri starts the new process
/// *before* the old one exits -- so the new one arrives at this door while the
/// old one is still holding it, for a few hundred milliseconds. Refusing at
/// once would put "already open" on the screen after every restore, which is
/// the moment a shopkeeper is least able to shrug it off.
use std::path::Path;
use std::time::{Duration, Instant};

const LOCK_FILE: &str = "shopos.lock";

/// Left by a second copy for the first to find: "show your window".
const WAKE_FILE: &str = "shopos.wake";

/// Left by the first copy once its window is up again: "I heard, and I am alive".
const AWAKE_FILE: &str = "shopos.awake";

/// Which process holds the folder, so a stuck one can be named and ended.
const PID_FILE: &str = "shopos.pid";

/// How long a second copy waits for the first to answer before calling it stuck.
/// Long enough for a slow machine busy migrating its books; the window is up by
/// then, because it is shown before anything slow starts.
pub const ANSWER_WAIT: Duration = Duration::from_secs(8);

/// What `hold` says when another copy has the folder.
pub const ALREADY_OPEN: &str = "ShopOS is already open for this shop on this machine. Use the window \
                                that is already open, or close it and start ShopOS again.";

/// How long a new copy waits for an old one to finish exiting.
pub const RESTART_GRACE: Duration = Duration::from_secs(5);

/// Held for as long as this process owns the folder. Dropping it lets the
/// next copy in.
pub struct Held(#[allow(dead_code)] std::fs::File);

/// Managed only by the copy that won, so a command that must not run in a
/// second copy -- throwing away a staged restore -- can ask.
pub struct Instance(#[allow(dead_code)] pub Held);

/// Takes the folder, waiting up to `wait` for another copy to let go of it.
pub fn hold(dir: &Path, wait: Duration) -> Result<Held, String> {
    let path = dir.join(LOCK_FILE);
    let started = Instant::now();
    loop {
        match open_exclusive(&path) {
            Ok(file) => return Ok(Held(file)),
            Err(e) if is_held_elsewhere(&e) && started.elapsed() < wait => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) if is_held_elsewhere(&e) => return Err(ALREADY_OPEN.into()),
            Err(e) => return Err(format!("Could not open {}: {e}", path.display())),
        }
    }
}

#[cfg(windows)]
fn open_exclusive(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        // No sharing at all: while this handle is open, every other open of
        // the file fails with a sharing violation.
        .share_mode(0)
        .open(path)
}

/// Elsewhere the file is opened and nothing is excluded. ShopOS ships for
/// Windows; `File::try_lock` would do this properly and is newer than the
/// toolchain this crate promises to build on.
#[cfg(not(windows))]
fn open_exclusive(path: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

/// Asks the copy that holds the folder to bring its window forward, and waits
/// for it to say it did.
///
/// A till started twice -- by Windows at sign-in from two places, or a
/// double-click on a slow machine -- used to put a second window up saying
/// "already open". The second copy now leaves this and goes, and the first
/// shows itself.
///
/// Until 9 Dec the second copy went without waiting for an answer, and a first
/// copy that was stuck with no window -- hung while starting, or while closing
/// -- answered nothing. Every double-click then did nothing at all, and the
/// only way out was Task Manager. So the first copy now answers from its own
/// window thread, which is the part that is stuck when the window is, and
/// false here means nobody answered.
pub fn ask_to_show(dir: &Path, wait: Duration) -> bool {
    let awake = dir.join(AWAKE_FILE);
    let _ = std::fs::remove_file(&awake);
    let _ = std::fs::write(dir.join(WAKE_FILE), b"show");
    let started = Instant::now();
    while started.elapsed() < wait {
        if std::fs::remove_file(&awake).is_ok() {
            return true;
        }
        // This copy has no window yet (`lib.rs`, `run`), so nothing waits on it.
        std::thread::sleep(Duration::from_millis(200));
    }
    // Taken back, so a copy that comes round later does not jump forward unasked.
    let _ = std::fs::remove_file(dir.join(WAKE_FILE));
    false
}

/// In the copy that holds the folder: watches for `ask_to_show` and brings the
/// main window to the front when it comes. A file looked at twice a second,
/// because it needs no crate and the folder is this copy's own.
///
/// The answer is written from the window's own thread, after the window is
/// shown, so a copy whose window thread is hung does not answer.
pub fn watch(app: tauri::AppHandle, dir: std::path::PathBuf) {
    use tauri::Manager;
    let wake = dir.join(WAKE_FILE);
    let awake = dir.join(AWAKE_FILE);
    let _ = std::fs::remove_file(&wake);
    let _ = std::fs::write(dir.join(PID_FILE), std::process::id().to_string());
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        if std::fs::remove_file(&wake).is_ok() {
            let handle = app.clone();
            let awake = awake.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                let _ = std::fs::write(&awake, b"shown");
            });
        }
    });
}

/// The process that wrote the pid file, if one did. A copy from before 9 Dec
/// writes none, and is left alone.
pub fn holder(dir: &Path) -> Option<u32> {
    std::fs::read_to_string(dir.join(PID_FILE)).ok()?.trim().parse().ok()
}

/// Asks the person whether to end the copy that is not answering. Yes is the
/// only thing that ends it.
#[cfg(windows)]
pub fn ask_to_end_stuck() -> bool {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONWARNING, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO};
    let text = HSTRING::from(
        "ShopOS is already running on this computer but is not responding, so its window cannot be shown.\n\n\
         Close it and start ShopOS again?\n\n\
         Your bills are safe: everything saved stays saved.",
    );
    let caption = HSTRING::from("ShopOS");
    unsafe { MessageBoxW(None, &text, &caption, MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST) == IDYES }
}

#[cfg(not(windows))]
pub fn ask_to_end_stuck() -> bool {
    false
}

/// Says that a stuck copy could not be ended here, and what to do instead.
#[cfg(windows)]
pub fn say_end_it_by_hand(why: &str) {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_TOPMOST};
    let text = HSTRING::from(format!(
        "ShopOS is already running but not responding, and could not be closed from here ({why}).\n\n\
         Open Task Manager (Ctrl+Shift+Esc), end shopos-pos.exe on the Details tab, and start ShopOS again."
    ));
    let caption = HSTRING::from("ShopOS");
    unsafe { MessageBoxW(None, &text, &caption, MB_OK | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST) };
}

#[cfg(not(windows))]
pub fn say_end_it_by_hand(_why: &str) {}

/// Ends the stuck copy, after checking the process is really ShopOS: a pid is
/// reused once its process has gone, and the number in the file could by now
/// belong to anything.
#[cfg(windows)]
pub fn end_stuck(pid: u32) -> Result<(), String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    if pid == std::process::id() {
        return Err("it is this copy".into());
    }
    let ours = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()))
        .ok_or("this copy's own name is unknown")?;
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, false, pid)
            .map_err(|e| format!("could not reach it: {e}"))?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let named = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let theirs = String::from_utf16_lossy(&buf[..len as usize]).to_lowercase();
        let result = if named.is_err() || !theirs.ends_with(&format!("\\{ours}")) {
            Err("the process in the note is not ShopOS".into())
        } else {
            TerminateProcess(process, 1).map_err(|e| format!("Windows refused: {e}")).map(|_| {
                WaitForSingleObject(process, 5_000);
            })
        };
        let _ = CloseHandle(process);
        result
    }
}

#[cfg(not(windows))]
pub fn end_stuck(_pid: u32) -> Result<(), String> {
    Err("only on Windows".into())
}

fn is_held_elsewhere(e: &std::io::Error) -> bool {
    // ERROR_SHARING_VIOLATION, and ERROR_LOCK_VIOLATION for good measure.
    cfg!(windows) && matches!(e.raw_os_error(), Some(32) | Some(33))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join("shopos-instance-tests").join(name);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_second_copy_on_the_same_folder_is_turned_away() {
        let dir = scratch("second");
        let first = hold(&dir, Duration::ZERO).unwrap();

        let said = hold(&dir, Duration::from_millis(200)).err().expect("the second copy must not get in");
        assert!(said.contains("already open"), "{said}");

        // And once the first has gone, the folder is free again.
        drop(first);
        assert!(hold(&dir, Duration::ZERO).is_ok());
    }

    /// Two companies on one machine are two folders, and both run.
    #[test]
    fn a_different_shop_is_not_held_up() {
        let a = hold(&scratch("shop-a"), Duration::ZERO).unwrap();
        let b = hold(&scratch("shop-b"), Duration::ZERO);
        assert!(b.is_ok());
        drop(a);
    }

    /// The restart after a restore: the old copy is still exiting when the new
    /// one arrives.
    #[test]
    fn a_restart_waits_for_the_copy_that_is_exiting() {
        let dir = scratch("restart");
        let old = hold(&dir, Duration::ZERO).unwrap();
        let exiting = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop(old);
        });

        let started = Instant::now();
        assert!(hold(&dir, RESTART_GRACE).is_ok(), "the new copy should get in once the old one leaves");
        assert!(started.elapsed() >= Duration::from_millis(200));
        exiting.join().unwrap();
    }

    /// A copy that never answers is reported as stuck, and the request is
    /// taken back so it does not jump forward later unasked.
    #[test]
    fn a_copy_that_does_not_answer_is_called_stuck() {
        let dir = scratch("no-answer");
        assert!(!ask_to_show(&dir, Duration::from_millis(400)));
        assert!(!dir.join(WAKE_FILE).exists());
    }

    #[test]
    fn a_copy_that_answers_is_left_to_show_itself() {
        let dir = scratch("answers");
        let d = dir.clone();
        let first = std::thread::spawn(move || {
            let wake = d.join(WAKE_FILE);
            for _ in 0..50 {
                if std::fs::remove_file(&wake).is_ok() {
                    std::fs::write(d.join(AWAKE_FILE), b"shown").unwrap();
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        });
        assert!(ask_to_show(&dir, Duration::from_secs(3)));
        first.join().unwrap();
    }

    /// A pid in the note is only ended if it is really ShopOS: a pid is reused
    /// once its process is gone.
    #[test]
    fn only_shopos_is_ever_ended() {
        assert!(end_stuck(std::process::id()).is_err(), "never this copy");
        let mut other = std::process::Command::new("ping").args(["-n", "6", "127.0.0.1"])
            .stdout(std::process::Stdio::null()).spawn().unwrap();
        let said = end_stuck(other.id()).err().expect("ping is not ShopOS");
        assert!(said.contains("not ShopOS"), "{said}");
        assert!(other.try_wait().unwrap().is_none(), "and it is still running");
        let _ = other.kill();
        let _ = other.wait();
    }

    #[test]
    fn the_holder_is_read_from_its_note() {
        let dir = scratch("pid");
        assert_eq!(holder(&dir), None);
        std::fs::write(dir.join(PID_FILE), "4242
").unwrap();
        assert_eq!(holder(&dir), Some(4242));
    }
}
