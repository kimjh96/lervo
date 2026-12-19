import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildRelationWeb,
  governingDocumentsFor,
  governingIndexFromRelationWeb,
} from "@lervo/repository-knowledge";

import {
  markTurnGovernanceShown,
  pendingTurnGovernance,
  readTurnGovernance,
  recordTurnGovernance,
  turnGovernanceSummary,
  writeGoverningIndex,
} from "../src/turn-governance.js";

function webOf(documents: { path: string; content: string; role: string }[]) {
  return buildRelationWeb({
    documents,
    trackedFiles: [...documents.map((document) => document.path), "apps/cli/src/upgrade.ts"],
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: [],
    observedRevision: null,
  }).web;
}

const index = governingIndexFromRelationWeb(
  webOf([
    {
      path: "docs/decisions/0001-upgrade.md",
      content: "# Upgrade\n\nThe policy lives in `apps/cli/src/upgrade.ts`.\n",
      role: "canonical_documents",
    },
    {
      path: "docs/specifications/cli.md",
      content: "# CLI\n\nEverything under `apps/cli/`.\n",
      role: "canonical_documents",
    },
    {
      path: "docs/decisions/0000-old.md",
      content: "---\nstatus: superseded\n---\n# Old\n\n`apps/cli/src/upgrade.ts`\n",
      role: "canonical_documents",
    },
    { path: "docs/evidence/run.md", content: "`apps/cli/src/upgrade.ts`\n", role: "evidence" },
    {
      path: "docs/roadmap/plan.md",
      content: "Delivered in `apps/cli/src/upgrade.ts`.\n",
      role: "canonical_documents",
    },
  ]),
);

describe("governing index", () => {
  it("maps named files and directories to current canonical documents", () => {
    expect(governingDocumentsFor(index, "apps/cli/src/upgrade.ts")).toEqual([
      "docs/decisions/0001-upgrade.md",
      "docs/specifications/cli.md",
    ]);
    expect(governingDocumentsFor(index, "apps/cli/src/other.ts")).toEqual([
      "docs/specifications/cli.md",
    ]);
    expect(governingDocumentsFor(index, "packages/x/src/a.ts")).toEqual([]);
  });

  it("keeps a weak mention from hiding a later strong one of the same path", () => {
    const later = governingIndexFromRelationWeb(
      webOf([
        {
          path: "docs/decisions/0002-later.md",
          content: "The CLI lives in `apps/cli`.\n\nEverything under `apps/cli/` follows it.\n",
          role: "canonical_documents",
        },
      ]),
    );
    // `apps/cli` alone is a weak mention; the later `apps/cli/` is strong and must win.
    expect(governingDocumentsFor(later, "apps/cli/src/upgrade.ts")).toEqual([
      "docs/decisions/0002-later.md",
    ]);
  });
});

describe("governing index bound", () => {
  it("marks a document past the reference bound as truncated", () => {
    // References are bounded in document order, so a code path after 600 links is not recorded;
    // the truncated mark records that the document may govern more than the index lists.
    const links = Array.from({ length: 600 }, (_, item) => `[d${item}](d${item}.md)`).join(" ");
    const big = governingIndexFromRelationWeb(
      webOf([
        {
          path: "docs/decisions/0009-big.md",
          content: `${links}\n\n\`src/late.ts\`\n`,
          role: "canonical_documents",
        },
      ]),
    );
    expect(big.truncated).toEqual(["docs/decisions/0009-big.md"]);
  });
});

const checkout = "/work/repo";
const read = (...paths: string[]) => ({
  kind: "read" as const,
  paths: paths.map((path) => `${checkout}/${path}`),
});
const wrote = (...paths: string[]) => ({
  kind: "write" as const,
  paths: paths.map((path) => `${checkout}/${path}`),
});
const UPGRADE_CANON = ["docs/decisions/0001-upgrade.md", "docs/specifications/cli.md"];

/** One Stop: by default the turn queried, selected the upgrade canon, and read nothing first. */
function stop(input: {
  root: string;
  session: string;
  turnKey: string;
  at: string;
  changedPaths?: readonly string[];
  selectedPaths?: readonly string[];
  steps?: Parameters<typeof recordTurnGovernance>[0]["steps"];
  query?: Parameters<typeof recordTurnGovernance>[0]["query"];
}) {
  return recordTurnGovernance({
    changedPaths: ["apps/cli/src/upgrade.ts"],
    selectedPaths: UPGRADE_CANON,
    steps: { status: "observed", steps: [] },
    query: "ran",
    checkout,
    ...input,
  });
}

describe("turn governance", () => {
  it("records misses of selected canon, shows them once, and summarizes the miss rate", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
    // Without an index nothing is recorded, so absence never reads as zero misses.
    await stop({ root, session: "ses_a", turnKey: "evt_zero", at: "2026-11-01T00:00:00.000Z" });
    expect(await readTurnGovernance(root)).toBeNull();

    await writeGoverningIndex(root, index);
    // The turn edited the specification itself, so only the decision it never read is missed.
    await stop({
      root,
      session: "ses_a",
      turnKey: "evt_one",
      changedPaths: ["apps/cli/src/upgrade.ts", "docs/specifications/cli.md"],
      at: "2026-11-01T01:00:00.000Z",
    });
    const missed = await readTurnGovernance(root);
    expect(missed!.pending).toMatchObject([
      {
        session: "ses_a",
        kind: "missed",
        changed: ["apps/cli/src/upgrade.ts"],
        missed: ["docs/decisions/0001-upgrade.md"],
        shownAt: null,
      },
    ]);
    expect(pendingTurnGovernance(missed, "ses_a")?.line).toContain(
      "changed apps/cli/src/upgrade.ts without first reading the selected canon that names it: docs/decisions/0001-upgrade.md",
    );
    // A retried Stop for the same turn records nothing new.
    await stop({ root, session: "ses_a", turnKey: "evt_one", at: "2026-11-01T01:01:00.000Z" });
    expect((await readTurnGovernance(root))!.turns).toHaveLength(1);
    // Marking an older pending check leaves the current one pending.
    await markTurnGovernanceShown(
      root,
      "ses_a",
      "2026-10-31T00:00:00.000Z",
      "2026-11-01T01:05:00.000Z",
    );
    expect(pendingTurnGovernance(await readTurnGovernance(root), "ses_a")).not.toBeNull();
    await markTurnGovernanceShown(
      root,
      "ses_a",
      "2026-11-01T01:00:00.000Z",
      "2026-11-01T01:05:00.000Z",
    );
    expect(pendingTurnGovernance(await readTurnGovernance(root), "ses_a")).toBeNull();

    // Both sources read before the edit: nothing is missed.
    await stop({
      root,
      session: "ses_a",
      turnKey: "evt_two",
      steps: {
        status: "observed",
        steps: [read(...UPGRADE_CANON), wrote("apps/cli/src/upgrade.ts")],
      },
      at: "2026-11-01T02:00:00.000Z",
    });
    const consulted = await readTurnGovernance(root);
    expect(consulted!.pending).toEqual([]);
    expect(turnGovernanceSummary(consulted, new Date("2026-11-01T03:00:00.000Z"))).toEqual({
      namedTurnCount: 2,
      noQueryTurnCount: 0,
      queryUnknownTurnCount: 0,
      governedTurnCount: 2,
      missedTurnCount: 1,
      missedUnknownTurnCount: 0,
    });
    expect(turnGovernanceSummary(consulted, new Date("2026-11-09T03:00:00.000Z"))).toEqual({
      namedTurnCount: 0,
      noQueryTurnCount: 0,
      queryUnknownTurnCount: 0,
      governedTurnCount: 0,
      missedTurnCount: 0,
      missedUnknownTurnCount: 0,
    });
  });

  it("counts a turn with no query apart, tells it to query, and keeps unknowns unknown", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
    await writeGoverningIndex(root, index);
    // No query and nothing selected: canon names the change, but none governs it.
    await stop({
      root,
      session: "ses_a",
      turnKey: "evt_none",
      selectedPaths: [],
      query: "none",
      at: "2026-11-01T01:00:00.000Z",
    });
    let state = await readTurnGovernance(root);
    expect(state!.pending).toMatchObject([{ session: "ses_a", kind: "no_query", missed: [] }]);
    expect(pendingTurnGovernance(state, "ses_a")?.line).toBe(
      "Lervo check: this session's last turn changed apps/cli/src/upgrade.ts, which canon names, without a knowledge query. Run lervo knowledge query for the change before building on it.",
    );
    // Query runs unknown and reads unknown: counted as unknown, and no check is shown.
    await stop({
      root,
      session: "ses_b",
      turnKey: "evt_unknown",
      query: "unknown",
      steps: { status: "unknown", reason: "transcript_unreadable" },
      at: "2026-11-01T01:01:00.000Z",
    });
    // A change no canon names counts nowhere.
    await stop({
      root,
      session: "ses_c",
      turnKey: "evt_unnamed",
      changedPaths: ["packages/x/src/a.ts"],
      query: "none",
      at: "2026-11-01T01:02:00.000Z",
    });
    state = await readTurnGovernance(root);
    expect(pendingTurnGovernance(state, "ses_b")).toBeNull();
    expect(pendingTurnGovernance(state, "ses_c")).toBeNull();
    expect(state!.turns.find((turn) => turn.turnKey === "evt_unknown")).toMatchObject({
      missedCount: null,
      query: "unknown",
    });
    expect(turnGovernanceSummary(state, new Date("2026-11-01T02:00:00.000Z"))).toEqual({
      namedTurnCount: 2,
      noQueryTurnCount: 1,
      queryUnknownTurnCount: 1,
      governedTurnCount: 0,
      missedTurnCount: 0,
      missedUnknownTurnCount: 1,
    });
  });

  it("shows a session only its own check and never lets another session's Stop clear it (pli_a0dcee25)", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
    await writeGoverningIndex(root, index);
    await stop({ root, session: "ses_a", turnKey: "evt_a", at: "2026-11-01T01:00:00.000Z" });
    // Another session's Stop that missed nothing leaves the first session's check in place.
    await stop({
      root,
      session: "ses_b",
      turnKey: "evt_b",
      steps: { status: "observed", steps: [read(...UPGRADE_CANON)] },
      at: "2026-11-01T01:01:00.000Z",
    });
    let state = await readTurnGovernance(root);
    expect(pendingTurnGovernance(state, "ses_a")?.pendingAt).toBe("2026-11-01T01:00:00.000Z");
    // A session that never changed governed paths is not told about another session's turn.
    expect(pendingTurnGovernance(state, "ses_b")).toBeNull();
    expect(pendingTurnGovernance(state, "ses_c")).toBeNull();

    // A second session's misses at the same instant stay its own.
    await stop({ root, session: "ses_c", turnKey: "evt_c", at: "2026-11-01T01:00:00.000Z" });
    await markTurnGovernanceShown(
      root,
      "ses_c",
      "2026-11-01T01:00:00.000Z",
      "2026-11-01T01:05:00.000Z",
    );
    state = await readTurnGovernance(root);
    expect(pendingTurnGovernance(state, "ses_c")).toBeNull();
    expect(pendingTurnGovernance(state, "ses_a")?.line).toContain(
      "this session's last turn changed apps/cli/src/upgrade.ts",
    );
    expect(state!.turns.map((turn) => turn.turnKey)).toEqual(["evt_a", "evt_b", "evt_c"]);
  });

  it("keeps both sessions' checks when their Stops overlap, and a shown mark beside an overlapping Stop (Orin, #1834)", async () => {
    const overlap = (root: string, session: string, at: string) =>
      stop({ root, session, turnKey: `evt_${session}`, at });
    for (let round = 0; round < 8; round += 1) {
      const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
      await writeGoverningIndex(root, index);
      await Promise.all([
        overlap(root, "ses_a", "2026-11-01T01:00:00.000Z"),
        overlap(root, "ses_b", "2026-11-01T01:00:01.000Z"),
      ]);
      let state = await readTurnGovernance(root);
      expect(state!.pending.map((entry) => entry.session).sort()).toEqual(["ses_a", "ses_b"]);
      expect(state!.turns).toHaveLength(2);

      // One session's prompt marks its check shown while another session's Stop records.
      await Promise.all([
        markTurnGovernanceShown(
          root,
          "ses_a",
          "2026-11-01T01:00:00.000Z",
          "2026-11-01T01:05:00.000Z",
        ),
        overlap(root, "ses_c", "2026-11-01T01:05:00.000Z"),
      ]);
      state = await readTurnGovernance(root);
      expect(pendingTurnGovernance(state, "ses_a")).toBeNull();
      expect(pendingTurnGovernance(state, "ses_b")).not.toBeNull();
      expect(pendingTurnGovernance(state, "ses_c")).not.toBeNull();
    }
  });

  it("keeps a bounded number of sessions' checks and counts no turn the earlier check recorded", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
    await mkdir(join(root, ".lervo", "state"), { recursive: true });
    await writeFile(
      join(root, ".lervo", "state", "turn-governance.json"),
      JSON.stringify({
        schemaVersion: 1,
        turns: [
          {
            turnKey: "evt_old",
            at: "2026-11-01T00:00:00.000Z",
            changedCount: 1,
            governingCount: 1,
            missedCount: 1,
          },
        ],
        pending: {
          turnKey: "evt_old",
          at: "2026-11-01T00:00:00.000Z",
          changed: ["apps/cli/src/upgrade.ts"],
          missed: ["docs/decisions/0001-upgrade.md"],
          shownAt: null,
        },
      }),
    );
    const legacy = await readTurnGovernance(root);
    expect(legacy).toMatchObject({ schemaVersion: 3, pending: [] });
    // The ADR-0552 record counted every naming source, selected or not, so it counts nothing now.
    expect(turnGovernanceSummary(legacy, new Date("2026-11-01T01:00:00.000Z"))).toMatchObject({
      namedTurnCount: 0,
      governedTurnCount: 0,
      missedTurnCount: 0,
    });

    await writeGoverningIndex(root, index);
    for (let position = 0; position < 65; position += 1)
      await stop({
        root,
        session: `ses_${position}`,
        turnKey: `evt_${position}`,
        at: new Date(Date.parse("2026-11-01T01:00:00.000Z") + position * 1000).toISOString(),
      });
    const bounded = await readTurnGovernance(root);
    expect(bounded!.pending).toHaveLength(64);
    expect(pendingTurnGovernance(bounded, "ses_0")).toBeNull();
    expect(pendingTurnGovernance(bounded, "ses_1")).not.toBeNull();
    expect(pendingTurnGovernance(bounded, "ses_64")).not.toBeNull();
  });

  it("keeps a version 2 session's unshown check, and counts no turn the earlier check recorded", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
    await mkdir(join(root, ".lervo", "state"), { recursive: true });
    const pending = {
      session: "ses_v2",
      turnKey: "evt_v2",
      at: "2026-11-01T00:00:00.000Z",
      changed: ["apps/cli/src/upgrade.ts"],
      missed: ["docs/decisions/0001-upgrade.md"],
      shownAt: null,
    };
    await writeFile(
      join(root, ".lervo", "state", "turn-governance.json"),
      JSON.stringify({
        schemaVersion: 2,
        turns: [
          {
            turnKey: "evt_v2",
            at: "2026-11-01T00:00:00.000Z",
            changedCount: 1,
            governingCount: 2,
            missedCount: 1,
          },
        ],
        pending: [pending],
      }),
    );
    const state = await readTurnGovernance(root);
    expect(state).toMatchObject({ schemaVersion: 3, pending: [pending] });
    expect(pendingTurnGovernance(state, "ses_v2")).not.toBeNull();
    expect(turnGovernanceSummary(state, new Date("2026-11-01T01:00:00.000Z"))).toMatchObject({
      namedTurnCount: 0,
      governedTurnCount: 0,
      missedTurnCount: 0,
    });
  });
});
