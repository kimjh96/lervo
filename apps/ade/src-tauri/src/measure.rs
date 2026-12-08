//! The interface harness (ADE performance, "Measurement"; roadmap S1.6b). With
//! `LERVO_ADE_MEASURE=<scenario>` and `LERVO_ADE_MEASURE_OUT=<absolute path>`, the page learns its
//! scenario before its first script runs, measures it in this webview, and writes one report.
//! Without both variables nothing is injected and the commands refuse, so a user's app never
//! measures.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::plugin::{Builder, TauriPlugin};
use tauri::window::Color;
use tauri::{Runtime, WebviewWindow};

/// A scenario name the page understands, such as `cold-start` or `idle-hidden`.
fn scenario_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

/// The measurement this process runs, when the harness started it.
#[derive(Clone)]
pub struct Measurement {
    scenario: String,
    out: PathBuf,
    /// When `main` began, in Unix milliseconds, so the harness splits the time before navigation.
    main_epoch_ms: u128,
}

impl Measurement {
    /// Reads the harness's variables; any missing or malformed one turns measurement off.
    pub fn from_environment(main_started: SystemTime) -> Option<Self> {
        let scenario = std::env::var("LERVO_ADE_MEASURE").ok()?;
        let out = PathBuf::from(std::env::var_os("LERVO_ADE_MEASURE_OUT")?);
        let main_epoch_ms = main_started.duration_since(UNIX_EPOCH).ok()?.as_millis();
        (scenario_name(&scenario) && out.is_absolute()).then_some(Self {
            scenario,
            out,
            main_epoch_ms,
        })
    }
}

/// The plugin that tells the page its scenario, before any page script runs.
pub fn plugin<R: Runtime>(measurement: Option<&Measurement>) -> TauriPlugin<R> {
    let builder = Builder::new("measure");
    match measurement {
        Some(measurement) => builder
            .js_init_script(format!(
                "globalThis.__LERVO_MEASURE__ = {{ scenario: \"{}\", mainEpochMs: {} }};",
                measurement.scenario, measurement.main_epoch_ms
            ))
            .build(),
        None => builder.build(),
    }
}

/// Writes the page's report, a JSON document of at most 1 MiB, where the harness reads it.
#[tauri::command]
pub fn measure_report(
    state: tauri::State<'_, Option<Measurement>>,
    report: String,
) -> Result<(), String> {
    let measurement = state.inner().as_ref().ok_or("measurement_off")?;
    if report.len() > 1024 * 1024 {
        return Err("measure_report_too_large".to_owned());
    }
    write_whole(&measurement.out, report.as_bytes())
        .map_err(|_| "measure_report_unwritten".to_owned())
}

/// Writes `bytes` beside `out` and renames them onto it, so `out` appears only whole. The harness
/// waits for `out` to exist and then parses it, so a report written in place could be read half
/// written.
fn write_whole(out: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut partial = out.as_os_str().to_owned();
    partial.push(".partial");
    let partial = PathBuf::from(partial);
    std::fs::write(&partial, bytes)?;
    std::fs::rename(&partial, out)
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

#[cfg(test)]
mod tests {
    use super::{scenario_name, write_whole};

    #[test]
    fn accepts_only_plain_scenario_names() {
        assert!(scenario_name("cold-start"));
        assert!(!scenario_name(""));
        assert!(!scenario_name("x\"; alert(1); \""));
        assert!(!scenario_name(&"a".repeat(33)));
    }

    #[test]
    fn a_report_appears_only_whole() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let out = dir.path().join("report.json");
        write_whole(&out, b"{\"frames\":1}")?;
        assert_eq!(std::fs::read(&out)?, b"{\"frames\":1}");
        assert!(!dir.path().join("report.json.partial").exists());

        // A write that cannot finish leaves no report for the harness to parse: the bytes go
        // beside it first, never into `out` itself.
        let failed = dir.path().join("failed.json");
        std::fs::create_dir(dir.path().join("failed.json.partial"))?;
        assert!(write_whole(&failed, b"{}").is_err());
        assert!(!failed.exists());
        Ok(())
    }
}
