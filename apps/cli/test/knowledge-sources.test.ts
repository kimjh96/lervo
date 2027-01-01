import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  collectExecutionEventSources,
  loadRepositoryKnowledgePolicy,
  scanRepositoryKnowledge,
} from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import { citedLocalEvidence, collectLocalKnowledgeSources } from "../src/knowledge-sources.js";

/** Records `context.selected` events numbered from `from` up to `to`. */
function recordSelections(
  storage: Awaited<ReturnType<typeof openProjectStorage>>,
  { from, to, documentBytes }: { from: number; to: number; documentBytes: number },
): void {
  storage.events.transact((transaction) => {
    for (let index = from; index < to; index += 1)
      transaction.append({
        eventId: `evt_page_cli_${String(index).padStart(8, "0")}`,
        projectId: storage.manifest.projectId,
        runId: "run_page_cli_0001",
        sessionId: "ses_page_cli_0001",
        type: "context.selected",
        schemaVersion: 1,
        actor: { kind: "system" },
        occurredAt: "2026-09-28T00:00:00.000Z",
        policyVersion: `sha256:${"b".repeat(64)}`,
        payload: { documentId: "a".repeat(documentBytes) },
      });
  });
}

it("collects complete SQLite execution originals beyond the legacy corpus without writing new events", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cli-paged-evidence-"));
  try {
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_page_cli_0001" }));
    const storage = await openProjectStorage(root);
    let head;
    try {
      recordSelections(storage, { from: 0, to: 4_100, documentBytes: 4_000 });
      head = storage.events.latest();
      // The legacy 16 MiB corpus keeps only its newest originals (ADR-0554); paging keeps all.
      expect(collectExecutionEventSources({ events: storage.events }).length).toBeLessThan(4_100);
    } finally {
      await storage.close();
    }
    const sources = await collectLocalKnowledgeSources(root);
    expect(sources).toHaveLength(4_100);
    expect(sources[0]!.path).toBe("@event/evt_page_cli_00000000");
    expect(JSON.parse(sources.at(-1)!.content)).toEqual(head);
    const reopened = await openProjectStorage(root);
    try {
      expect(reopened.events.latest()).toEqual(head);
      expect(reopened.events.verifyIntegrity().eventCount).toBe(4_100);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("answers for cited units as a scan that holds every source of the store does (ADR-1199)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cli-cited-evidence-"));
  const projectId = "prj_cited_cli_0001";
  try {
    await applyInitPlan(await createInitPlan({ root, projectId }));
    const policy = await loadRepositoryKnowledgePolicy(root);
    const evidence = citedLocalEvidence(root);
    const absent = { versionIds: ["uv_absent"], unitIds: ["unit_absent"] };
    const ask = (units: { unitId: string; unitVersionId: string }[]) =>
      evidence.held(
        {
          versionIds: new Set([...units.map((unit) => unit.unitVersionId), ...absent.versionIds]),
          unitIds: new Set([...units.map((unit) => unit.unitId), ...absent.unitIds]),
        },
        { projectId, limits: policy.limits },
      );
    for (const [from, to] of [
      [0, 30],
      [30, 35],
    ] as const) {
      const storage = await openProjectStorage(root);
      try {
        recordSelections(storage, { from, to, documentBytes: 10 });
      } finally {
        await storage.close();
      }
      const scan = await scanRepositoryKnowledge({
        repositoryRoot: root,
        projectId,
        policy,
        supplementalSources: await evidence.collect(),
      });
      const units = scan.units.filter(({ unitKind }) => unitKind === "event");
      expect(units).toHaveLength(to);
      expect(await ask(units)).toEqual({
        versionIds: new Set(units.map((unit) => unit.unitVersionId)),
        unitIds: new Set(units.map((unit) => unit.unitId)),
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
