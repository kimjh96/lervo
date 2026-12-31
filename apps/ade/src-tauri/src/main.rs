//! The Lervo desktop shell (ADR-0613). It opens the window that renders the React interface and
//! relays between the interface and the session host, which owns every process.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_update;
mod commands;
mod files;
mod host_link;
mod host_program;
mod inbox;
mod late_lines;
mod login_path;
mod material;
mod measure;
mod notifications;
mod record_lines;
mod scroll_record;
#[cfg(all(test, unix))]
mod test_program;
mod view_moves;
#[cfg(target_os = "macos")]
mod web_view;
mod window;

use std::process::ExitCode;

use lervo_session_transport::paths::Layout;

use crate::commands::Relay;

/// What the harness's terminal says after the code of a measurement that did not start.
const NOT_MEASURED: &str = "Lervo could not start this measurement.";

fn main() -> ExitCode {
    let started = std::time::SystemTime::now();
    let path = login_path::LoginPath::resolve();
    let relay = Relay::new(host_program::HostProgram::locate(path), Layout::for_user());
    let measurement = match measure::Measurement::from_environment(started) {
        Ok(measurement) => measurement,
        Err(code) => {
            eprintln!("{code}: {NOT_MEASURED}");
            return ExitCode::FAILURE;
        }
    };
    let focus = window::LaunchFocus::for_launch(measurement.is_some());
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(focus.takes());
    #[cfg(all(unix, not(target_os = "macos")))]
    let builder = builder.manage(notifications::SessionBus::default());
    let result = builder
        // The system's open panel picks a project folder or a mark image (Lervo ADE projects).
        .plugin(tauri_plugin_dialog::init())
        .plugin(material::plugin())
        .plugin(measure::plugin(measurement.as_ref()))
        .manage(relay)
        .manage(view_moves::ViewMoveLog::new(Layout::for_user()))
        .manage(late_lines::LateLineLog::new(Layout::for_user()))
        .manage(scroll_record::ScrollRecord::new(Layout::for_user()))
        .manage(measurement.clone())
        .manage(focus)
        .manage(app_update::Relaunch::new(focus))
        .manage(app_update::LaunchPlan::from_arguments(std::env::args_os()))
        .setup(move |app| {
            window::open(app, measurement.as_ref())?;
            #[cfg(debug_assertions)]
            window::apply_development_appearance(app);
            Ok(())
        })
        .on_page_load(window::on_page_load)
        .invoke_handler(tauri::generate_handler![
            commands::host_connect,
            commands::host_take,
            commands::host_send,
            commands::host_replace,
            app_update::app_versions,
            app_update::app_restart,
            app_update::app_planned_host_restart,
            app_update::app_clear_planned_host_restart,
            window::window_ready,
            window::window_painted,
            measure::measure_report,
            measure::measure_hide,
            measure::measure_opaque,
            measure::measure_smallest,
            measure::measure_store,
            notifications::notify,
            files::pasted_files,
            files::describe_files,
            files::read_image_file,
            files::reveal_file,
            files::open_folder,
            view_moves::record_view_moves,
            late_lines::record_late_lines,
            scroll_record::page_scroll_limits,
            scroll_record::record_page_scroll
        ])
        .run(tauri::generate_context!());
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Lervo could not open its window: {error}");
            ExitCode::FAILURE
        }
    }
}
