// ADR-0840: a query reads the evidence window apart from its scan, so the window's units must be the
// units a scan of the same sources makes, its contract must fail as the scan's did, and its units
// must be made only when impact analysis asks for one.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import * as sourceUnits from "../src/repository-source-units.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";
import { supplementalRepositorySource } from "../src/supplemental-evidence-source.js";
import { recordedEvidence, SupplementalEvidenceUnits } from "../src/supplemental-evidence-units.js";
import type { RepositorySupplementalSource } from "../src/types.js";

const projectId = "prj_evidencewindow";
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function eventSource(name: string, content = `{"eventId":"${name}"}\n`) {
  return {
    path: `@event/${name}`,
    kind: "execution_event",
    origin: "execution_event_store",
    adapter: "lervo.execution-event",
    classification: "ordinary",
    unitKind: "event",
    locator: `event:${name}`,
    title: name,
    content,
  } satisfies RepositorySupplementalSource;
}

const verificationSource = {
  path: "@verification/ver_window",
  kind: "verification_result",
  origin: "verification_event_cas",
  adapter: "lervo.verification",
  classification: "ordinary",
  unitKind: "verification",
  locator: "verification:ver_window",
  title: "Window check",
  content: '{"status":"passed"}\n',
} satisfies RepositorySupplementalSource;

const window = [eventSource("evt_first"), eventSource("evt_second"), verificationSource];
const ids = (units: { versionIds: Set<string>; unitIds: Set<string> }) => ({
  versionIds: [...units.versionIds].sort(),
  unitIds: [...units.unitIds].sort(),
});

describe("the evidence window read apart from the scan (ADR-0840)", () => {
  it("holds exactly the evidence units a scan of the same sources makes, retained or not", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-evidence-window-"));
    roots.push(root);
    // A total byte budget of one source leaves the others observed only; their units still count.
    const scan = await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId,
      policy: {
        ...defaultRepositoryKnowledgePolicy,
        limits: { maxFiles: 100, maxFileBytes: 4096, maxTotalBytes: 24 },
      },
      supplementalSources: window,
      observeRevision: async () => ({ status: "unavailable", reason: "git_head_unavailable" }),
    });
    const scanned = scan.units.filter((unit) => unit.path.startsWith("@"));
    expect(scanned).toHaveLength(window.length);
    expect(scan.sources.some((source) => source.contentRetention === "observed_only")).toBe(true);
    const evidence = new SupplementalEvidenceUnits(projectId, window, 4096);

    const held = evidence.held({
      versionIds: new Set([...scanned.map((unit) => unit.unitVersionId), "uv_elsewhere"]),
      unitIds: new Set([...scanned.map((unit) => unit.unitId), "unit_elsewhere"]),
    });

    expect(ids(held)).toEqual({
      versionIds: scanned.map((unit) => unit.unitVersionId).sort(),
      unitIds: scanned.map((unit) => unit.unitId).sort(),
    });
  });

  it.each([
    {
      case: "a path outside the evidence namespace",
      sources: [{ ...eventSource("evt_first"), path: "docs/event.md" }],
      code: "knowledge_evidence_source_invalid",
    },
    {
      case: "a unit kind that is not its source kind's",
      sources: [{ ...eventSource("evt_first"), unitKind: "verification" as const }],
      code: "knowledge_evidence_source_invalid",
    },
    {
      case: "two sources at one path",
      sources: [eventSource("evt_first"), eventSource("evt_first", "other\n")],
      code: "knowledge_evidence_source_invalid",
    },
    {
      case: "a source past the file byte limit",
      sources: [eventSource("evt_first", "x".repeat(65))],
      code: "knowledge_source_limit_exceeded",
    },
  ])("fails as the scan did for $case", ({ sources, code }) => {
    expect(() => new SupplementalEvidenceUnits(projectId, sources, 64)).toThrow(
      expect.objectContaining({ code }),
    );
  });

  it("makes its units only when asked, and once", async () => {
    const made = vi.spyOn(sourceUnits, "supplementalEvidenceUnit");
    const evidence = new SupplementalEvidenceUnits(projectId, window, 4096);
    // Nothing deferred makes them either.
    await new Promise((resolve) => setImmediate(resolve));
    expect(made).not.toHaveBeenCalled();

    const asked = { versionIds: new Set(["uv_elsewhere"]), unitIds: new Set<string>() };
    evidence.held(asked);
    evidence.held(asked);

    expect(made).toHaveBeenCalledTimes(window.length);
  });

  it("records one preparation's ask and compares a later window with it", () => {
    const [first, second] = window;
    const cited = sourceUnits.supplementalEvidenceUnit(
      projectId,
      supplementalRepositorySource(projectId, first!),
      first!,
    );
    const asked = { versionIds: new Set([cited.unitVersionId]), unitIds: new Set([cited.unitId]) };
    const recorded = recordedEvidence(new SupplementalEvidenceUnits(projectId, window, 4096));
    expect(recorded.consulted()).toBeNull();

    recorded.evidence.held(asked);
    const consulted = recorded.consulted()!;

    expect(consulted).toEqual({ asked: ids(asked), held: ids(asked) });
    // The window moved on and still holds the cited event, or moved past it.
    expect(
      new SupplementalEvidenceUnits(projectId, [first!, second!], 4096).holdsAsBefore(consulted),
    ).toBe(true);
    expect(new SupplementalEvidenceUnits(projectId, [second!], 4096).holdsAsBefore(consulted)).toBe(
      false,
    );
  });

  it("records the ask of a preparation without a window as holding nothing", () => {
    const asked = { versionIds: new Set(["uv_elsewhere"]), unitIds: new Set(["u_elsewhere"]) };
    const recorded = recordedEvidence(undefined);

    expect(recorded.evidence.held(asked)).toEqual({ versionIds: new Set(), unitIds: new Set() });
    expect(recorded.consulted()).toEqual({
      asked: ids(asked),
      held: { versionIds: [], unitIds: [] },
    });
  });
});
