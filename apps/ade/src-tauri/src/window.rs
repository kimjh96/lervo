//! The window opens hidden (`tauri.conf.json`) and shows once its page has painted the launch
//! view, so it never shows an empty window while the webview starts (ADE motion, "Launch").
//!
//! WebKit draws nothing for a window that is not on screen, so a window shown when its page could
//! paint still showed its bare material until the first frame landed, for seconds when the Mac
//! was short of memory. The window therefore goes on screen fully transparent, so WebKit draws
//! into it, and turns opaque when the page reports its first frame, or after a bound.

use serde_json::json;
use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{Emitter, Runtime, Webview, WebviewWindow, Window, WindowEvent};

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
    match measurement {
        Some(measurement) => measurement.shape(window).build()?,
        None => window.build()?,
    };
    Ok(())
}

/// How long a transparent window waits for its page's first frame before it turns opaque anyway.
const PAINT_WAIT: std::time::Duration = std::time::Duration::from_millis(600);

/// Puts the window on screen, transparent, so WebKit draws the launch view into it.
/// `public/launch.js` calls it as soon as the document's stylesheets have loaded, and
/// `window_painted` once a frame has landed.
#[tauri::command]
pub fn window_ready(window: WebviewWindow) {
    let window = window.as_ref().window();
    if window.is_visible().unwrap_or(false) {
        return;
    }
    set_opacity(&window, 0.0);
    if window.show().is_ok() {
        let _ = window.set_focus();
    }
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
    if !window.is_visible().unwrap_or(false) && window.show().is_ok() {
        let _ = window.set_focus();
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
    use tauri::Manager;
    let theme = match std::env::var("LERVO_ADE_APPEARANCE").as_deref() {
        Ok("light") => tauri::Theme::Light,
        Ok("dark") => tauri::Theme::Dark,
        _ => return,
    };
    for window in app.webview_windows().values() {
        let _ = window.set_theme(Some(theme));
    }
}

/// The page event that reports a click which brought the window forward, at its place in the
/// page's coordinates.
pub const ACTIVATED_BY_CLICK: &str = "lervo:activated-by-click";

/// How recent the last left mouse press must be for an activation to count as a click.
#[cfg(target_os = "macos")]
const CLICK_WINDOW_SECONDS: f64 = 0.5;

/// Reports a click that brought the window forward. WebKit spends that click on activating the
/// window and never shows it to the page, so the page replays it (ADE design patterns, "The first
/// click acts"). It counts as a click when the left button went down within the last half second
/// and the pointer is over the window's content: a quick click is often released before the window
/// becomes key, and Command-Tab or a click in the Dock leave the pointer elsewhere or no press.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Focused(true)) || !clicked_just_now() {
        return;
    }
    let (Ok(cursor), Ok(origin), Ok(size), Ok(scale)) = (
        window.cursor_position(),
        window.inner_position(),
        window.inner_size(),
        window.scale_factor(),
    ) else {
        return;
    };
    let (dx, dy) = (
        cursor.x - f64::from(origin.x),
        cursor.y - f64::from(origin.y),
    );
    if dx < 0.0 || dy < 0.0 || dx >= f64::from(size.width) || dy >= f64::from(size.height) {
        return;
    }
    let _ = window.emit(
        ACTIVATED_BY_CLICK,
        json!({ "x": dx / scale, "y": dy / scale }),
    );
}

/// Whether the left mouse button went down within `CLICK_WINDOW_SECONDS`.
#[cfg(target_os = "macos")]
fn clicked_just_now() -> bool {
    use objc2_core_graphics::{CGEventSource, CGEventSourceStateID, CGEventType};
    CGEventSource::seconds_since_last_event_type(
        CGEventSourceStateID::CombinedSessionState,
        CGEventType::LeftMouseDown,
    ) < CLICK_WINDOW_SECONDS
}

/// Elsewhere a click that activates a window reaches the page, so nothing needs replaying.
#[cfg(not(target_os = "macos"))]
fn clicked_just_now() -> bool {
    false
}

#[cfg(test)]
mod tests {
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
}
