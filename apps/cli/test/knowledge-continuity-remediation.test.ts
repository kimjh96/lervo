import { describe, expect, it } from "vitest";

import { continuityRemediation } from "../src/knowledge-continuity-remediation.js";
import {
  HOST_RESIDENT_ACTIVATION_RETRY_CEILING_MILLISECONDS,
  HOST_RESIDENT_ACTIVATION_RETRY_MILLISECONDS,
} from "../src/knowledge-host-activation-retry.js";

describe("continuity remediation for resident admission (ADR-0470)", () => {
  it("names the failed cycle code and the JSON doctor command", () => {
    const remedy = continuityRemediation({
      code: "resident_cycle_failed",
      severity: "attention",
      detail: "source_bytes_changed",
    });
    expect(remedy).toContain("source_bytes_changed");
    expect(remedy).toContain("lervo knowledge convergence doctor --json");
    expect(remedy).toContain("lastFailure");
  });

  it("says that a damaged record of the residents leaves them unknown", () => {
    const remedy = (detail: string) =>
      continuityRemediation({ code: "resident_health_unread", severity: "attention", detail });
    for (const damaged of ["SQLITE_NOTADB", "SQLITE_CORRUPT"]) {
      expect(remedy(damaged)).toContain(
        `.lervo/state/knowledge/resident-health.sqlite (${damaged})`,
      );
      expect(remedy(damaged)).toContain("unknown, not no");
      expect(remedy(damaged)).toContain("Move it, with any file beside it");
    }
    // A read that may succeed the next time never asks for the file to be moved.
    expect(remedy("SQLITE_BUSY")).toContain("The next report reads it again");
    expect(remedy("SQLITE_BUSY")).not.toContain("Move it");
  });

  it("names what ends a stop for a missing Lervo setup, which no retry ends (ADR-0987)", () => {
    const remedy = continuityRemediation({
      code: "resident_cycle_failed",
      severity: "attention",
      detail: "knowledge_store_view_setup_uncommitted",
    });
    expect(remedy).toContain("knowledge_store_view_setup_uncommitted");
    expect(remedy).toContain("merge that branch into the default branch");
    expect(remedy).not.toContain("retries automatically");
  });

  it("says that a plan an agent declined needs no work, and when it is planned again (ADR-1213)", () => {
    const remedy = continuityRemediation({
      code: "convergence_attention",
      severity: "attention",
      detail: "knowledge_sources_parked",
    });
    expect(remedy).toContain("proposal_declined source is a change Lervo would write");
    expect(remedy).toContain("nothing is left to do for it");
    expect(remedy).toContain("when the committed file or Lervo's own text changes");
  });

  it("never asks for a Node or a manual worker while the host resident serves the checkout", () => {
    const pending = continuityRemediation({
      code: "continuity_pending",
      severity: "info",
      detail: null,
    });
    expect(pending).toContain("nothing is needed");
    expect(pending).not.toMatch(/worker --watch|Register a Node/u);
  });

  it("names lervo upgrade and the activation blocker for a held resident", () => {
    const held = continuityRemediation({
      code: "event_schema_outdated",
      severity: "attention",
      detail: "reader_inventory_node_health_stale",
    });
    expect(held).toContain("lervo upgrade");
    expect(held).toContain("reader_inventory_node_health_stale");
    expect(held).toContain("lervo repository node status");
  });

  it("names the code of a start that failed, and unknown without one", () => {
    const failed = continuityRemediation({
      code: "resident_start_failed",
      severity: "attention",
      detail: "event_writer_coordinate_invalid",
    });
    expect(failed).toContain("Lervo could not start the knowledge resident for this checkout");
    expect(failed).toContain("(event_writer_coordinate_invalid)");
    expect(
      continuityRemediation({ code: "resident_start_failed", severity: "attention", detail: null }),
    ).toContain("(unknown)");
    expect(failed).toContain(
      `every ${HOST_RESIDENT_ACTIVATION_RETRY_MILLISECONDS / 60_000} minutes, doubling to ${HOST_RESIDENT_ACTIVATION_RETRY_CEILING_MILLISECONDS / 3_600_000} hours`,
    );
  });

  it("tells a hold for a newer event schema apart from an outdated writer", () => {
    const newer = continuityRemediation({
      code: "event_schema_newer",
      severity: "attention",
      detail: "event_writer_schema_newer",
    });
    expect(newer).toContain("newer than the release running its knowledge resident reads");
    expect(newer).toContain("event_writer_schema_newer");
    expect(newer).not.toContain("older than schema");
  });

  it("names the missing or conflicting delegation-bound definition and its remedy (ADR-0477)", () => {
    expect(
      continuityRemediation({
        code: "delegation_missing",
        severity: "attention",
        detail: "convergence_seed_definition_conflict",
      }),
    ).toContain("never overwrites a file it did not install");
    expect(
      continuityRemediation({
        code: "definition_exchange_unavailable",
        severity: "attention",
        detail: "hub_definitions_unsupported",
      }),
    ).toContain("The Hub is retired (ADR-0694)");
  });

  it("points an unserved checkout at the host resident service or its Node", () => {
    expect(
      continuityRemediation({
        code: "continuity_unobserved",
        severity: "attention",
        detail: "host_resident_absent",
      }),
    ).toContain("host_service stage installs the host resident service");
    expect(
      continuityRemediation({
        code: "resident_not_running",
        severity: "attention",
        detail: "node_served",
      }),
    ).toContain("lervo repository node status");
  });
});
