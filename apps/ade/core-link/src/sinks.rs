//! Where the link sends what the session host keeps about the resident processes: reports for
//! its diagnostics log, and each process's standard error for a log of its own. The session host
//! names both once, before it serves, so the first process already has them.

use std::sync::OnceLock;

use lervo_session_core::ports::{CoreErrors, CoreReport, CoreReports};

#[derive(Default)]
pub(crate) struct Sinks {
    reports: OnceLock<CoreReports>,
    errors: OnceLock<CoreErrors>,
}

impl Sinks {
    /// Names where reports go. The first place named stays.
    pub(crate) fn report_to(&self, reports: CoreReports) {
        let _ = self.reports.set(reports);
    }

    /// Names where each process's standard error goes. The first place named stays.
    pub(crate) fn errors_to(&self, errors: CoreErrors) {
        let _ = self.errors.set(errors);
    }

    /// Reports `report` to the session host's diagnostics log, when it said where.
    pub(crate) fn report(&self, report: CoreReport) {
        if let Some(reports) = self.reports.get() {
            reports(report);
        }
    }

    /// Where a process's standard error goes, or `None` when it is discarded.
    pub(crate) fn errors(&self) -> Option<CoreErrors> {
        self.errors.get().cloned()
    }
}
