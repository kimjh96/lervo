//! Trackpad events for the conversation's scroll scenes (ADE motion, "Conversation scroll"). A
//! script that sets `scrollTop` skips WebKit's own scrolling, momentum included, so a scene hands its
//! wheel steps to the shell and each reaches the web view as the event a trackpad sends. Nothing is
//! posted to the system: only this window's web view receives them.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use tauri::WebviewWindow;

use super::Measurement;

/// The most steps one call takes, about a minute of a trackpad's events.
const STEPS_AT_MOST: usize = 4096;
/// The longest wait one step names.
const WAIT_AT_MOST_MS: u64 = 5_000;

/// One trackpad event and the wait after it. `phase` and `momentum` carry Core Graphics' scroll and
/// momentum phases, and a positive `delta` reads up.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WheelStep {
    delta: i32,
    phase: i64,
    momentum: i64,
    wait_ms: u64,
}

fn accepted(steps: &[WheelStep]) -> bool {
    steps.len() <= STEPS_AT_MOST && steps.iter().all(|step| step.wait_ms <= WAIT_AT_MOST_MS)
}

/// Sends the steps in order and answers, for each, when it reached the web view, in Unix
/// milliseconds, and the pixels sent up to then.
#[tauri::command]
pub async fn measure_wheel(
    state: tauri::State<'_, Option<Measurement>>,
    window: WebviewWindow,
    steps: Vec<WheelStep>,
) -> Result<Vec<(f64, i64)>, String> {
    state.inner().as_ref().ok_or("measurement_off")?;
    if !accepted(&steps) {
        return Err("measure_wheel_out_of_bounds".to_owned());
    }
    let mut sent = Vec::with_capacity(steps.len());
    let mut total = 0_i64;
    let mut due = tokio::time::Instant::now();
    for step in steps {
        let (answer, answered) = tokio::sync::oneshot::channel();
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                // The scene that asked may have ended with its window; nobody then waits for this.
                let _ = answer.send(post(&target, step).then(epoch_ms));
            })
            .map_err(|_| "measure_wheel_failed".to_owned())?;
        let at = answered
            .await
            .ok()
            .flatten()
            .ok_or("measure_wheel_failed")?;
        total += i64::from(step.delta);
        sent.push((at, total));
        // Waits run from when each step was due, so a slow one does not stretch the gesture.
        due += Duration::from_millis(step.wait_ms);
        tokio::time::sleep_until(due).await;
    }
    Ok(sent)
}

fn epoch_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_secs_f64() * 1000.0)
}

/// Gives the web view one event, over the middle of the window. It runs on the main thread.
#[cfg(target_os = "macos")]
fn post(window: &WebviewWindow, step: WheelStep) -> bool {
    use objc2_app_kit::NSEvent;
    use objc2_core_foundation::CGPoint;
    use objc2_core_graphics::{CGEvent, CGEventField, CGScrollEventUnit};

    let send = || {
        let ns_window = super::web_view::ns_window(window)?;
        let web_view = super::web_view::web_view(&ns_window)?;
        let scale = window.scale_factor().ok()?;
        let corner = window.outer_position().ok()?.to_logical::<f64>(scale);
        let size = window.outer_size().ok()?.to_logical::<f64>(scale);
        let number = i64::try_from(ns_window.windowNumber()).ok()?;
        let event =
            CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, step.delta, 0, 0)?;
        for (field, value) in [
            (CGEventField::ScrollWheelEventIsContinuous, 1),
            (CGEventField::ScrollWheelEventScrollPhase, step.phase),
            (CGEventField::ScrollWheelEventMomentumPhase, step.momentum),
            (CGEventField::MouseEventWindowUnderMousePointer, number),
            (
                CGEventField::MouseEventWindowUnderMousePointerThatCanHandleThisEvent,
                number,
            ),
        ] {
            CGEvent::set_integer_value_field(Some(&event), field, value);
        }
        CGEvent::set_location(
            Some(&event),
            CGPoint::new(corner.x + size.width / 2.0, corner.y + size.height / 2.0),
        );
        web_view.scrollWheel(&*NSEvent::eventWithCGEvent(&event)?);
        Some(())
    };
    send().is_some()
}

#[cfg(not(target_os = "macos"))]
fn post(_window: &WebviewWindow, _step: WheelStep) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::{STEPS_AT_MOST, WAIT_AT_MOST_MS, WheelStep, accepted};

    const STEP: WheelStep = WheelStep {
        delta: 1,
        phase: 2,
        momentum: 0,
        wait_ms: 16,
    };

    #[test]
    fn a_gesture_is_bounded_in_steps_and_waits() {
        assert!(accepted(&[STEP; STEPS_AT_MOST]));
        assert!(!accepted(&[STEP; STEPS_AT_MOST + 1]));
        assert!(!accepted(&[WheelStep {
            wait_ms: WAIT_AT_MOST_MS + 1,
            ..STEP
        }]));
    }

    #[test]
    fn a_step_reads_as_the_page_writes_it() {
        let step: Result<WheelStep, _> =
            serde_json::from_str(r#"{"delta":-40,"phase":2,"momentum":0,"waitMs":16}"#);
        assert!(step.is_ok_and(|step| step.delta == -40 && step.wait_ms == 16));
        assert!(serde_json::from_str::<WheelStep>(r#"{"delta":1}"#).is_err());
    }
}
