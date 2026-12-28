//! The interface harness (ADE performance, "Measurement"; roadmap S1.6b). With
//! `LERVO_ADE_MEASURE=<scenario>` and `LERVO_ADE_MEASURE_OUT=<absolute path>`, the page learns its
//! scenario before its first script runs, measures it in this webview, and writes one report.
//! Without a scenario nothing is injected and the commands refuse, so a user's app never
//! measures; a scenario that cannot be measured ends the app with a code. `LERVO_ADE_MEASURE_ROOM=<project>/<title>` names the conversation a room scenario
//! reads and the project that holds it, so the same scenes read a room of the app's own session
//! host, which the harness never writes into.

use std::ffi::OsString;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::plugin::{Builder, TauriPlugin};
use tauri::window::Color;
use tauri::{Manager, Runtime, Theme, WebviewWindow, WebviewWindowBuilder};

/// The longest scenario name, its appearance's end included.
const SCENARIO_LIMIT: usize = 32;

/// A scenario name the page understands, such as `cold-start` or `idle-hidden`.
fn scenario_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= SCENARIO_LIMIT
        && value.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

/// A room a room scenario reads, its project's name and its title as the sidebar shows them; the
/// page splits them at the first slash.
fn room_title(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 200
}

/// The measurement this process runs, when the harness started it.
#[derive(Clone)]
pub struct Measurement {
    scenario: String,
    out: PathBuf,
    /// The conversation a room scenario reads, or none for the scripted core's conversations.
    room: Option<String>,
    /// When `main` began, in Unix milliseconds, so the harness splits the time before navigation.
    main_epoch_ms: u128,
}

impl Measurement {
    /// Reads the harness's variables, or none when no harness names a scenario. A malformed or
    /// missing one is refused by its code: an app that opened without measuring would be a window
    /// in the user's own store, and its harness would wait for a report that never comes.
    pub fn from_environment(main_started: SystemTime) -> Result<Option<Self>, &'static str> {
        let Some(scenario) = std::env::var_os("LERVO_ADE_MEASURE") else {
            return Ok(None);
        };
        Self::asked(
            scenario,
            std::env::var_os("LERVO_ADE_MEASURE_OUT"),
            std::env::var_os("LERVO_ADE_MEASURE_ROOM"),
            main_started,
        )
        .map(Some)
    }

    /// The measurement the harness's variables ask for, or the code of the one that is wrong.
    fn asked(
        scenario: OsString,
        out: Option<OsString>,
        room: Option<OsString>,
        main_started: SystemTime,
    ) -> Result<Self, &'static str> {
        let scenario = scenario
            .into_string()
            .ok()
            .filter(|name| scenario_name(name))
            .ok_or("measure_scenario_refused")?;
        let out = out
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or("measure_out_refused")?;
        let room = room
            .map(|title| {
                title
                    .into_string()
                    .ok()
                    .filter(|title| room_title(title))
                    .ok_or("measure_room_refused")
            })
            .transpose()?;
        let main_epoch_ms = main_started
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "measure_clock_refused")?
            .as_millis();
        Ok(Self {
            scenario,
            out,
            room,
            main_epoch_ms,
        })
    }

    /// The appearance the scenario names with its `-light` or `-dark` end.
    fn theme(&self) -> Option<Theme> {
        if self.scenario.ends_with("-light") {
            Some(Theme::Light)
        } else if self.scenario.ends_with("-dark") {
            Some(Theme::Dark)
        } else {
            None
        }
    }

    /// Shapes the measured window apart from the user's own: its page keeps its state in a store
    /// of its own that lives only in memory, so a measurement or capture never reads or writes the
    /// projects and lists the user's window keeps in the app's WebKit store, and a cold start
    /// starts from none. A scenario that names an appearance opens this window in it, native
    /// material included, and leaves the system's appearance alone (ADE craft rules, 17).
    pub fn shape<'a, R: Runtime, M: Manager<R>>(
        &self,
        window: WebviewWindowBuilder<'a, R, M>,
    ) -> WebviewWindowBuilder<'a, R, M> {
        window.incognito(true).theme(self.theme())
    }
}

/// What `measure_store` answers when the page's WebKit store lives only in memory.
/// `scripts/capture-window.mjs` finds it in a shell before it opens one, because an older shell
/// measured in the user's own WebKit store, and keeps a frame only when the page reports it.
const PRIVATE_STORE: &str = "lervo-measure-private-store";

/// The plugin that tells the page its scenario, before any page script runs.
pub fn plugin<R: Runtime>(measurement: Option<&Measurement>) -> TauriPlugin<R> {
    let builder = Builder::new("measure");
    match measurement {
        Some(measurement) => builder
            .js_init_script(format!(
                "globalThis.__LERVO_MEASURE__ = {{ scenario: \"{}\", mainEpochMs: {}, room: {} }};",
                measurement.scenario,
                measurement.main_epoch_ms,
                room_literal(measurement.room.as_deref())
            ))
            .build(),
        None => builder.build(),
    }
}

/// Names the WebKit store the page keeps its state in, as the webview itself reports it:
/// `PRIVATE_STORE` for one that lives only in memory, `persistent` for one on disk, which is the
/// user's. A capture keeps a frame only for the first, so a window that stops being shaped apart
/// fails instead of passing on a mark.
/// It runs on the main thread, where AppKit and WebKit must be read.
#[tauri::command]
pub fn measure_store(
    state: tauri::State<'_, Option<Measurement>>,
    window: WebviewWindow,
) -> Result<&'static str, String> {
    state.inner().as_ref().ok_or("measurement_off")?;
    store_name(persistent(&window))
}

/// The answer `measure_store` gives for what the webview reported about its store.
fn store_name(persistent: Option<bool>) -> Result<&'static str, String> {
    match persistent {
        Some(false) => Ok(PRIVATE_STORE),
        Some(true) => Ok("persistent"),
        None => Err("measure_store_unread".to_owned()),
    }
}

/// Makes a measured window draw while the app a person is using covers it, so a run neither waits
/// for a free screen nor asks for one (pli_38cafb8e). The user's own window keeps WebKit's rule,
/// which spares the Mac the frames nobody sees. Where WebKit does not take the setting, a covered
/// run stops as hidden (`src/platform/measure/hidden.ts`), and this says why.
#[cfg(target_os = "macos")]
pub fn draw_while_covered<R: Runtime>(window: &WebviewWindow<R>) {
    if !crate::web_view::of(window)
        .is_some_and(|view| lervo_webview_occlusion::draw_while_covered(&view))
    {
        eprintln!("measure_covered_drawing_unset: a covered window will measure nothing");
    }
}

#[cfg(not(target_os = "macos"))]
pub fn draw_while_covered<R: Runtime>(_window: &WebviewWindow<R>) {}

/// Whether the window's webview keeps its website data on disk, read by key from
/// `configuration.websiteDataStore.persistent`.
#[cfg(target_os = "macos")]
fn persistent(window: &WebviewWindow) -> Option<bool> {
    use objc2_foundation::{NSNumber, NSObjectNSKeyValueCoding, ns_string};

    crate::web_view::of(window)?
        .valueForKeyPath(ns_string!("configuration.websiteDataStore.persistent"))?
        .downcast::<NSNumber>()
        .ok()
        .map(|persistent| persistent.boolValue())
}

#[cfg(not(target_os = "macos"))]
fn persistent(_window: &WebviewWindow) -> Option<bool> {
    None
}

/// The room's title as a script literal: JSON escapes every quote and line break in it.
fn room_literal(room: Option<&str>) -> String {
    serde_json::to_string(&room).unwrap_or_else(|_| "null".to_owned())
}

/// The most bytes a report may hold.
const REPORT_LIMIT: usize = 1024 * 1024;

/// Writes the page's report, a JSON document of at most `REPORT_LIMIT` bytes, where the harness
/// reads it. The harness knows a run only by that file, so a report over the limit leaves its
/// refusal there: with nothing written, the run looked like an app that never ended its scene.
#[tauri::command]
pub fn measure_report(
    state: tauri::State<'_, Option<Measurement>>,
    report: String,
) -> Result<(), String> {
    let measurement = state.inner().as_ref().ok_or("measurement_off")?;
    write_report(measurement, &report)
}

fn write_report(measurement: &Measurement, report: &str) -> Result<(), String> {
    let write = |document: &str| {
        std::fs::write(&measurement.out, document)
            .map_err(|_| "measure_report_unwritten".to_owned())
    };
    if report.len() <= REPORT_LIMIT {
        return write(report);
    }
    let refused = "measure_report_too_large";
    let document = serde_json::json!({
        "scenario": measurement.scenario,
        "error": refused,
        "reportBytes": report.len(),
        "limitBytes": REPORT_LIMIT,
    });
    write(&document.to_string())?;
    Err(refused.to_owned())
}

/// Hides the window, for the idle scenario with a hidden window.
#[tauri::command]
pub fn measure_hide(
    state: tauri::State<'_, Option<Measurement>>,
    window: WebviewWindow,
) -> Result<(), String> {
    state.inner().as_ref().ok_or("measurement_off")?;
    window.hide().map_err(|_| "measure_hide_failed".to_owned())
}

/// Draws the window opaque, without the native material, for the idle scenario that tells the
/// material's share of a caret's redraw apart.
#[tauri::command]
pub fn measure_opaque(
    state: tauri::State<'_, Option<Measurement>>,
    window: WebviewWindow,
) -> Result<(), String> {
    state.inner().as_ref().ok_or("measurement_off")?;
    window
        .set_effects(None::<tauri::utils::config::WindowEffectsConfig>)
        .and_then(|()| window.set_background_color(Some(Color(255, 255, 255, 255))))
        .map_err(|_| "measure_opaque_failed".to_owned())
}

/// Gives the window the smallest size its configuration lets a person drag it to, for a scene that
/// reads a layout at its narrowest.
#[tauri::command]
pub fn measure_smallest(
    state: tauri::State<'_, Option<Measurement>>,
    window: WebviewWindow,
) -> Result<(), String> {
    state.inner().as_ref().ok_or("measurement_off")?;
    let smallest = window
        .config()
        .app
        .windows
        .iter()
        .find(|configured| configured.label == window.label())
        .and_then(|configured| Some((configured.min_width?, configured.min_height?)));
    let (width, height) = smallest.ok_or("measure_smallest_unset")?;
    window
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|_| "measure_smallest_failed".to_owned())
}

#[cfg(test)]
mod tests {
    use super::{
        Measurement, PRIVATE_STORE, REPORT_LIMIT, SCENARIO_LIMIT, room_literal, room_title,
        scenario_name, store_name, write_report,
    };

    /// A capture keeps a frame only for `PRIVATE_STORE`, so a store on disk, the user's, must
    /// never answer it, and an unread store must refuse rather than pass.
    #[test]
    fn only_a_store_in_memory_answers_the_private_mark() {
        assert_eq!(store_name(Some(false)), Ok(PRIVATE_STORE));
        assert_eq!(store_name(Some(true)), Ok("persistent"));
        assert_ne!(store_name(Some(true)), Ok(PRIVATE_STORE));
        assert_eq!(store_name(None), Err("measure_store_unread".to_owned()));
    }

    fn measuring(scenario: &str) -> Measurement {
        Measurement {
            scenario: scenario.to_owned(),
            out: "/tmp/report.json".into(),
            room: None,
            main_epoch_ms: 0,
        }
    }

    /// A window that opened without measuring would be one in the user's own store.
    #[test]
    fn a_malformed_measurement_is_refused_by_what_is_wrong() {
        let refusal = |scenario: &str, out: Option<&str>, room: Option<&str>| {
            Measurement::asked(
                scenario.into(),
                out.map(Into::into),
                room.map(Into::into),
                std::time::UNIX_EPOCH,
            )
            .err()
        };
        let out = Some("/tmp/report.json");
        let long = "a".repeat(SCENARIO_LIMIT + 1);
        assert_eq!(refusal("cold-start", out, None), None);
        assert_eq!(refusal("cold-start", out, Some("lervo/a room")), None);
        assert_eq!(refusal(&long, out, None), Some("measure_scenario_refused"));
        assert_eq!(
            refusal("cold-start", None, None),
            Some("measure_out_refused")
        );
        assert_eq!(
            refusal("cold-start", Some("report.json"), None),
            Some("measure_out_refused")
        );
        assert_eq!(
            refusal("cold-start", out, Some(" ")),
            Some("measure_room_refused")
        );
    }

    /// A runner waits for the report's file, and stops at once on the `error` it names.
    #[test]
    fn a_report_over_the_limit_leaves_its_refusal_where_the_runner_reads() {
        let out = std::env::temp_dir().join(format!("lervo-report-{}.json", std::process::id()));
        let measurement = Measurement {
            out: out.clone(),
            ..measuring("scroll-keys-light")
        };
        let most = "x".repeat(REPORT_LIMIT);
        assert_eq!(write_report(&measurement, &most), Ok(()));
        assert_eq!(std::fs::read_to_string(&out).unwrap(), most);
        assert_eq!(
            write_report(&measurement, &format!("{most}x")),
            Err("measure_report_too_large".to_owned())
        );
        let read: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&out).unwrap()).unwrap();
        std::fs::remove_file(&out).unwrap();
        assert_eq!(read["scenario"], "scroll-keys-light");
        assert_eq!(read["error"], "measure_report_too_large");
        assert_eq!(read["reportBytes"], REPORT_LIMIT + 1);
        assert_eq!(read["limitBytes"], REPORT_LIMIT);
    }

    #[test]
    fn opens_in_the_appearance_the_scenario_names() {
        assert_eq!(measuring("start-light").theme(), Some(tauri::Theme::Light));
        assert_eq!(
            measuring("long-conversation-dark").theme(),
            Some(tauri::Theme::Dark)
        );
        assert_eq!(measuring("cold-start").theme(), None);
        assert_eq!(measuring("darkish").theme(), None);
    }

    #[test]
    fn accepts_only_plain_scenario_names() {
        assert!(scenario_name("cold-start"));
        assert!(!scenario_name(""));
        assert!(!scenario_name("x\"; alert(1); \""));
        assert!(scenario_name(&"a".repeat(SCENARIO_LIMIT)));
        assert!(!scenario_name(&"a".repeat(SCENARIO_LIMIT + 1)));
    }

    #[test]
    fn injects_a_room_title_only_as_an_escaped_literal() {
        assert_eq!(room_literal(None), "null");
        assert_eq!(room_literal(Some("제품 개발")), "\"제품 개발\"");
        assert_eq!(
            room_literal(Some("x\"; alert(1); \"\n")),
            "\"x\\\"; alert(1); \\\"\\n\""
        );
        assert!(room_title("제품 개발"));
        assert!(!room_title(" "));
        assert!(!room_title(&"가".repeat(201)));
    }
}
