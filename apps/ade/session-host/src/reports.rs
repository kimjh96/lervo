//! What the core reports for the diagnostics log (session-host protocol, "Privacy and failure"):
//! a stream decoder that opened without routing its conversation, one routed again, one that
//! moved to another process inside a turn, a resident process that could not be started, one that
//! ended, and a session's end or a command ended for its memory that none of them took. Each
//! entry holds identifiers, numbers, and codes, never message text.

use lervo_session_core::ports::{CoreReport, CoreReports};

use crate::diagnostics::{Diagnostics, Field};

/// Where the core sends its reports: the diagnostics log, whose writer never blocks.
pub(crate) fn into_log(diagnostics: Diagnostics) -> CoreReports {
    std::sync::Arc::new(move |report| record(&diagnostics, &report))
}

fn record(diagnostics: &Diagnostics, report: &CoreReport) {
    match report {
        CoreReport::DecoderUnrouted {
            session_id,
            generation,
            named,
            reason,
        } => diagnostics.record(
            "decoder.unrouted",
            &[
                ("session", Field::Code(session_id)),
                ("generation", Field::Number(*generation)),
                ("named", Field::Number(u64::from(*named))),
                ("reason", Field::Code(reason)),
            ],
        ),
        CoreReport::DecoderRerouted {
            session_id,
            generation,
        } => diagnostics.record(
            "decoder.rerouted",
            &[
                ("session", Field::Code(session_id)),
                ("generation", Field::Number(*generation)),
            ],
        ),
        CoreReport::DecoderMoved {
            session_id,
            from,
            to,
            carried,
        } => diagnostics.record(
            "decoder.moved",
            &[
                ("session", Field::Code(session_id)),
                ("from", Field::Number(*from)),
                ("to", Field::Number(*to)),
                ("carried", Field::Number(u64::from(*carried))),
            ],
        ),
        CoreReport::CoreSwapped {
            generation,
            replaced,
            held,
            pinned,
            waiting,
        } => diagnostics.record(
            "core.swapped",
            &[
                ("generation", Field::Number(*generation)),
                ("replaced", Field::Number(*replaced)),
                ("held", Field::Number(*held)),
                ("pinned", Field::Number(*pinned)),
                ("waiting", Field::Number(*waiting)),
            ],
        ),
        CoreReport::CoreNotStarted {
            generation,
            program,
            cause,
        } => {
            // The log keeps no path: only the program's name, and whether the session host
            // looked it up on its `PATH` rather than running it from a path it was given.
            let path = std::path::Path::new(program);
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("");
            let looked_up = path.components().count() == 1;
            diagnostics.record(
                "core.not_started",
                &[
                    ("generation", Field::Number(*generation)),
                    ("program", Field::Code(name)),
                    ("onPath", Field::Number(u64::from(looked_up))),
                    ("cause", Field::Code(cause)),
                ],
            );
        }
        CoreReport::CoreExited {
            pid,
            generation,
            exit_code,
            signal,
            uptime_ms,
            in_flight,
            cause,
        } => {
            // A value the system did not give leaves its field out, so 0 always means 0.
            let number = |value: Option<i64>| value.and_then(|value| u64::try_from(value).ok());
            let optional = [
                ("pid", number(pid.map(i64::from))),
                ("exitCode", number(exit_code.map(i64::from))),
                ("signal", number(signal.map(i64::from))),
            ];
            let mut fields = vec![
                ("generation", Field::Number(*generation)),
                ("uptimeMs", Field::Number(*uptime_ms)),
                ("inFlight", Field::Number(*in_flight)),
                ("cause", Field::Code(cause)),
            ];
            fields.extend(
                optional
                    .into_iter()
                    .filter_map(|(name, value)| Some((name, Field::Number(value?)))),
            );
            diagnostics.record("core.exited", &fields);
        }
        CoreReport::SessionExitUnreported { session_id, cause } => diagnostics.record(
            "session.exit_unreported",
            &[
                ("session", Field::Code(session_id)),
                ("cause", Field::Code(cause)),
            ],
        ),
        CoreReport::CommandOutgrewUnreported { session_id, cause } => diagnostics.record(
            "session.command_outgrew_unreported",
            &[
                ("session", Field::Code(session_id)),
                ("cause", Field::Code(cause)),
            ],
        ),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use lervo_session_core::ports::CoreReport;

    use super::into_log;
    use crate::diagnostics::Diagnostics;

    /// The entries of the log at `path`, once it holds `count` of them.
    fn written(path: &std::path::Path, count: usize) -> Vec<serde_json::Value> {
        // The writer thread owns the file, so the entries arrive shortly after.
        let mut entries = Vec::new();
        for _ in 0..200 {
            entries = std::fs::read_to_string(path)
                .unwrap_or_default()
                .lines()
                .filter_map(|line| serde_json::from_str(line).ok())
                .collect();
            if entries.len() == count {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        entries
    }

    #[test]
    fn logs_why_no_core_took_the_report_of_an_ended_command() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("diagnostics.log");
        into_log(Diagnostics::open(path.clone(), 64 * 1024))(
            CoreReport::CommandOutgrewUnreported {
                session_id: "ses_1".to_owned(),
                cause: "core_takes_no_report",
            },
        );
        let entries = written(&path, 1);
        assert_eq!(entries[0]["event"], "session.command_outgrew_unreported");
        assert_eq!(entries[0]["session"], "ses_1");
        assert_eq!(entries[0]["cause"], "core_takes_no_report");
        Ok(())
    }

    #[test]
    fn logs_how_a_resident_process_ended_and_leaves_out_what_is_unknown() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("diagnostics.log");
        let reports = into_log(Diagnostics::open(path.clone(), 64 * 1024));
        reports(CoreReport::CoreExited {
            pid: Some(4242),
            generation: 2,
            exit_code: Some(1),
            signal: None,
            uptime_ms: 90_000,
            in_flight: 3,
            cause: "exited",
        });
        reports(CoreReport::CoreExited {
            pid: None,
            generation: 3,
            exit_code: None,
            signal: Some(9),
            uptime_ms: 5,
            in_flight: 0,
            cause: "killed",
        });
        let entries = written(&path, 2);
        assert_eq!(entries.len(), 2, "{entries:?}");
        assert_eq!(entries[0]["event"], "core.exited");
        assert_eq!(entries[0]["pid"], 4242);
        assert_eq!(entries[0]["generation"], 2);
        assert_eq!(entries[0]["exitCode"], 1);
        assert!(entries[0].get("signal").is_none());
        assert_eq!(entries[0]["uptimeMs"], 90_000);
        assert_eq!(entries[0]["inFlight"], 3);
        assert_eq!(entries[0]["cause"], "exited");
        assert!(entries[1].get("pid").is_none() && entries[1].get("exitCode").is_none());
        assert_eq!(entries[1]["signal"], 9);
        assert_eq!(entries[1]["cause"], "killed");
        Ok(())
    }

    #[test]
    fn logs_why_a_resident_process_could_not_be_started_without_its_path() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("diagnostics.log");
        let reports = into_log(Diagnostics::open(path.clone(), 64 * 1024));
        reports(CoreReport::CoreNotStarted {
            generation: 1,
            program: "lervo".to_owned(),
            cause: "core_program_not_found",
        });
        reports(CoreReport::CoreNotStarted {
            generation: 2,
            program: "/Users/someone/.local/bin/lervo".to_owned(),
            cause: "core_program_denied",
        });
        let entries = written(&path, 2);
        assert_eq!(entries.len(), 2, "{entries:?}");
        assert_eq!(entries[0]["event"], "core.not_started");
        assert_eq!(entries[0]["generation"], 1);
        assert_eq!(entries[0]["program"], "lervo");
        assert_eq!(entries[0]["onPath"], 1);
        assert_eq!(entries[0]["cause"], "core_program_not_found");
        assert_eq!(entries[1]["program"], "lervo");
        assert_eq!(entries[1]["onPath"], 0);
        assert_eq!(entries[1]["cause"], "core_program_denied");
        let text = std::fs::read_to_string(&path)?;
        assert!(!text.contains("someone"), "{text}");
        Ok(())
    }

    #[test]
    fn logs_a_swap_with_what_keeps_the_replaced_process_draining() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("diagnostics.log");
        let reports = into_log(Diagnostics::open(path.clone(), 64 * 1024));
        reports(CoreReport::CoreSwapped {
            generation: 3,
            replaced: 2,
            held: 1,
            pinned: 2,
            waiting: 0,
        });
        let entries = written(&path, 1);
        assert_eq!(entries.len(), 1, "{entries:?}");
        assert_eq!(entries[0]["event"], "core.swapped");
        assert_eq!(entries[0]["generation"], 3);
        assert_eq!(entries[0]["replaced"], 2);
        assert_eq!(entries[0]["held"], 1);
        assert_eq!(entries[0]["pinned"], 2);
        assert_eq!(entries[0]["waiting"], 0);
        Ok(())
    }

    #[test]
    fn logs_an_unrouted_decoder_and_its_rerouting_by_session_and_generation() -> std::io::Result<()>
    {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("diagnostics.log");
        let reports = into_log(Diagnostics::open(path.clone(), 64 * 1024));
        let session_id = "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c".to_owned();
        reports(CoreReport::DecoderUnrouted {
            session_id: session_id.clone(),
            generation: 3,
            named: false,
            reason: "advertisement_unknown",
        });
        reports(CoreReport::DecoderRerouted {
            session_id: session_id.clone(),
            generation: 3,
        });
        let entries = written(&path, 2);
        assert_eq!(entries.len(), 2, "{entries:?}");
        assert_eq!(entries[0]["event"], "decoder.unrouted");
        assert_eq!(entries[0]["session"], session_id.as_str());
        assert_eq!(entries[0]["generation"], 3);
        assert_eq!(entries[0]["named"], 0);
        assert_eq!(entries[0]["reason"], "advertisement_unknown");
        assert_eq!(entries[1]["event"], "decoder.rerouted");
        assert_eq!(entries[1]["session"], session_id.as_str());
        assert_eq!(entries[1]["generation"], 3);
        Ok(())
    }

    #[test]
    fn logs_a_decoder_that_moved_inside_a_turn_by_session_and_processes() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("diagnostics.log");
        let reports = into_log(Diagnostics::open(path.clone(), 64 * 1024));
        let session_id = "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c".to_owned();
        reports(CoreReport::DecoderMoved {
            session_id: session_id.clone(),
            from: 2,
            to: 3,
            carried: true,
        });
        let entries = written(&path, 1);
        assert_eq!(entries.len(), 1, "{entries:?}");
        assert_eq!(entries[0]["event"], "decoder.moved");
        assert_eq!(entries[0]["session"], session_id.as_str());
        assert_eq!(entries[0]["from"], 2);
        assert_eq!(entries[0]["to"], 3);
        assert_eq!(entries[0]["carried"], 1);
        Ok(())
    }
}
