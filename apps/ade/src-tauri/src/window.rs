//! The window opens hidden (`tauri.conf.json`) and shows once its page has painted the launch
//! view, so it never shows an empty window while the webview starts (ADE motion, "Launch").
//!
//! WebKit draws nothing for a window that is not on screen, so a window shown when its page could
//! paint still showed its bare material until the first frame landed, for seconds when the Mac
//! was short of memory. The window therefore goes on screen fully transparent, so WebKit draws
//! into it, and turns opaque when the page reports its first frame, or after a bound.

use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{Manager, Runtime, State, Webview, WebviewWindow, Window};

use crate::scroll_record::ScrollRecord;

/// Opens the window `tauri.conf.json` describes, which each configuration, the platform ones
/// included, leaves to the shell (`create: false`) so that a measured window opens shaped apart
/// from the user's (`measure`).
pub fn open<R: Runtime>(
    app: &tauri::App<R>,
    measurement: Option<&crate::measure::Measurement>,
) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or(tauri::Error::WindowNotFound)?;
    let window = tauri::WebviewWindowBuilder::from_config(app, &config)?;
    let window = match measurement {
        Some(measurement) => {
            let window = measurement.shape(window).build()?;
            crate::measure::draw_while_covered(&window);
            window
        }
        None => window.build()?,
    };
    app.state::<ScrollRecord>().watch(&window);
    hold_ends_under_momentum(&window);
    Ok(())
}

/// Starts each of the page's momentums where the fingers left it, so a push at a scroller's end
/// leaves it there (`lervo-momentum-start`). Where macOS does not allow it, this says so.
#[cfg(target_os = "macos")]
fn hold_ends_under_momentum<R: Runtime>(window: &WebviewWindow<R>) {
    let held = crate::web_view::of(window)
        .is_some_and(|view| lervo_momentum_start::start_where_the_fingers_left(&view));
    if !held {
        eprintln!("momentum_start_unset: a page pushed on at its end can leap from it");
    }
}

#[cfg(not(target_os = "macos"))]
fn hold_ends_under_momentum<R: Runtime>(_window: &WebviewWindow<R>) {}

/// Whether this launch takes focus from the app a person is using. A person's launch does. A
/// measured run, which a harness starts beside the person's work, shows its window without taking
/// focus, at launch or when the window shows: both activate the app over every other app
/// (pli_be273a55).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaunchFocus {
    Take,
    Leave,
}

impl LaunchFocus {
    /// A measured launch leaves focus where it is; every other launch takes it.
    pub fn for_launch(measured: bool) -> Self {
        if measured { Self::Leave } else { Self::Take }
    }

    pub fn takes(self) -> bool {
        self == Self::Take
    }
}

/// Puts the window on screen, focusing it when this launch takes focus.
fn show<R: Runtime>(window: &Window<R>, focus: LaunchFocus) {
    if window.show().is_ok() && focus.takes() {
        let _ = window.set_focus();
    }
}

/// How long a transparent window waits for its page's first frame before it turns opaque anyway.
const PAINT_WAIT: std::time::Duration = std::time::Duration::from_millis(600);

/// Puts the window on screen, transparent, so WebKit draws the launch view into it.
/// `public/launch.js` calls it as soon as the document's stylesheets have loaded, and
/// `window_painted` once a frame has landed.
#[tauri::command]
pub fn window_ready(window: WebviewWindow, focus: State<'_, LaunchFocus>) {
    let window = window.as_ref().window();
    if window.is_visible().unwrap_or(false) {
        return;
    }
    set_opacity(&window, 0.0);
    show(&window, *focus);
    // A page whose frame never reports still turns opaque.
    std::thread::spawn(move || {
        std::thread::sleep(PAINT_WAIT);
        reveal(&window);
    });
}

/// Turns the window opaque: its page has painted a frame (`public/launch.js`).
#[tauri::command]
pub fn window_painted(window: WebviewWindow) {
    reveal(&window.as_ref().window());
}

/// Shows the window when its page has finished loading, in case the page never asked.
pub fn on_page_load<R: Runtime>(webview: &Webview<R>, payload: &PageLoadPayload<'_>) {
    if payload.event() != PageLoadEvent::Finished {
        return;
    }
    let window = webview.window();
    if !window.is_visible().unwrap_or(false) {
        show(&window, *webview.state::<LaunchFocus>());
    }
    reveal(&window);
}

/// Makes the window opaque; an opaque window stays as it is.
fn reveal<R: Runtime>(window: &Window<R>) {
    set_opacity(window, 1.0);
}

/// Sets the native window's opacity on the main thread, where AppKit requires it. The window is
/// found among the application's windows by its pointer, so no raw pointer is dereferenced.
#[cfg(target_os = "macos")]
fn set_opacity<R: Runtime>(window: &Window<R>, alpha: f64) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let (Some(main_thread), Ok(pointer)) = (objc2::MainThreadMarker::new(), target.ns_window())
        else {
            return;
        };
        let application = objc2_app_kit::NSApplication::sharedApplication(main_thread);
        for ns_window in application.windows().iter() {
            if objc2::rc::Retained::as_ptr(&ns_window).cast::<std::ffi::c_void>()
                == pointer.cast_const()
            {
                ns_window.setAlphaValue(alpha);
            }
        }
    });
}

/// Elsewhere the window shows as WebKit draws it, so it stays opaque.
#[cfg(not(target_os = "macos"))]
fn set_opacity<R: Runtime>(_window: &Window<R>, _alpha: f64) {}

/// The appearance a development build was asked to open in, `LERVO_ADE_APPEARANCE=light` or
/// `dark`, so the window can be checked in both without changing the system's appearance (ADE
/// craft rules, 17). Only this window changes, with its native material, as the system's own
/// setting would change it. Release builds ignore it.
#[cfg(debug_assertions)]
pub fn apply_development_appearance<R: Runtime>(app: &tauri::App<R>) {
    let theme = match std::env::var("LERVO_ADE_APPEARANCE").as_deref() {
        Ok("light") => tauri::Theme::Light,
        Ok("dark") => tauri::Theme::Dark,
        _ => return,
    };
    for window in app.webview_windows().values() {
        let _ = window.set_theme(Some(theme));
    }
}

#[cfg(test)]
mod tests {
    use super::LaunchFocus;

    /// The windows a configuration's source lists, or none when it lists no window.
    fn windows(name: &str, source: &str) -> Vec<serde_json::Value> {
        let config: serde_json::Value = serde_json::from_str(source).expect(name);
        config["app"]["windows"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    }

    /// The windows among `windows` that Tauri would create before `open` does.
    fn created(windows: &[serde_json::Value]) -> usize {
        windows.iter().filter(|w| w["create"] != false).count()
    }

    /// Every Tauri configuration of the shell, with whether it must list the window.
    const CONFIGURATIONS: [(&str, &str, bool); 3] = [
        ("tauri.conf.json", include_str!("../tauri.conf.json"), true),
        (
            "tauri.macos.conf.json",
            include_str!("../tauri.macos.conf.json"),
            true,
        ),
        (
            "tauri.bundle.conf.json",
            include_str!("../tauri.bundle.conf.json"),
            false,
        ),
    ];

    /// A platform's or the bundle's configuration replaces the whole window list, so each file
    /// that lists a window must leave it to `open`, or the configured window takes the label `open`
    /// needs. The bundle's applies only to a release build, where a second window would stop the
    /// start.
    #[test]
    fn every_configuration_leaves_the_window_to_the_shell() {
        for (name, source, lists) in CONFIGURATIONS {
            let listed = windows(name, source);
            assert!(!lists || !listed.is_empty(), "{name} lists no window");
            assert_eq!(created(&listed), 0, "{name} creates its window");
        }
    }

    /// A configuration added beside these, such as `tauri.windows.conf.json`, joins the check
    /// above instead of creating its window unseen.
    #[test]
    fn the_check_reads_every_configuration_beside_it() {
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut present: Vec<String> = std::fs::read_dir(directory)
            .expect("the shell's directory")
            .map(|entry| {
                entry
                    .expect("an entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .filter(|name| name.starts_with("tauri") && name.ends_with(".conf.json"))
            .collect();
        present.sort();
        let mut checked: Vec<String> = CONFIGURATIONS
            .iter()
            .map(|(name, _, _)| (*name).to_owned())
            .collect();
        checked.sort();
        assert_eq!(present, checked);
    }

    /// The keys `base` sets that `window` leaves out.
    fn missing_keys(base: &serde_json::Value, window: &serde_json::Value) -> Vec<String> {
        base.as_object()
            .map(|keys| {
                keys.keys()
                    .filter(|key| window.get(key.as_str()).is_none())
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    /// A configuration that lists the window replaces the base's whole list, so its window sets
    /// every key the base's sets, or that platform's window loses it: `acceptFirstMouse` lived only
    /// in the base, and the macOS window never acted on the first click (pli_43091e77).
    #[test]
    fn every_listed_window_keeps_the_base_window_keys() {
        let (base_name, base_source, _) = CONFIGURATIONS[0];
        let base = windows(base_name, base_source);
        let base_window = base.first().expect("the base lists the window");
        for (name, source, _) in CONFIGURATIONS {
            for window in windows(name, source) {
                assert_eq!(
                    missing_keys(base_window, &window),
                    Vec::<String>::new(),
                    "{name} drops what the base window sets"
                );
            }
        }
    }

    #[test]
    fn a_window_that_drops_a_base_key_is_named() {
        let base = serde_json::json!({ "title": "Lervo", "acceptFirstMouse": true });
        let platform = serde_json::json!({ "title": "Lervo", "transparent": true });
        assert_eq!(missing_keys(&base, &platform), vec!["acceptFirstMouse"]);
        assert!(missing_keys(&base, &base).is_empty());
    }

    #[test]
    fn a_window_without_create_counts_as_created() {
        let listed = windows(
            "bundle",
            r#"{ "app": { "windows": [{ "label": "main" }, { "label": "b", "create": false }] } }"#,
        );
        assert_eq!(created(&listed), 1);
        assert_eq!(created(&windows("none", "{}")), 0);
    }

    #[test]
    fn a_measured_launch_leaves_focus_and_a_persons_launch_takes_it() {
        assert_eq!(LaunchFocus::for_launch(true), LaunchFocus::Leave);
        assert!(!LaunchFocus::for_launch(true).takes());
        assert_eq!(LaunchFocus::for_launch(false), LaunchFocus::Take);
        assert!(LaunchFocus::for_launch(false).takes());
    }
}
