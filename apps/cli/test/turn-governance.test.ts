import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildRelationWeb,
  governingDocumentsFor,
  governingIndexFromRelationWeb,
} from "@lervo/repository-knowledge";
import { inspectSetAsidePrivateRecords } from "@lervo/repository-knowledge-runtime";

import { linkTargets } from "../src/turn-governance-edited-canon.js";
import {
  markTurnGovernanceShown,
  pendingTurnGovernance,
  recordTurnGovernance,
} from "../src/turn-governance.js";
import { readTurnGovernance } from "../src/turn-governance-record.js";
import { turnGovernanceSummary } from "../src/turn-governance-tally.js";
import { governingNames, storeGoverningIndex } from "./governing-index-fixture.js";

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

const RECORD_ROOTS = ["docs/evidence"];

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
    {
      path: "docs/evidence/run.md",
      content: "`apps/cli/src/upgrade.ts`\n",
      role: "other_documents",
    },
    {
      path: "docs/roadmap/plan.md",
      content: "Delivered in `apps/cli/src/upgrade.ts`.\n",
      role: "canonical_documents",
    },
  ]),
  RECORD_ROOTS,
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
      RECORD_ROOTS,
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
      RECORD_ROOTS,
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
  checkout?: string;
}) {
  const {
    changedPaths = ["apps/cli/src/upgrade.ts"],
    checkout: changedIn = checkout,
    ...turn
  } = input;
  return recordTurnGovernance({
    changes: { told: [{ checkout: changedIn, paths: changedPaths }], untold: [] },
    selectedPaths: UPGRADE_CANON,
    steps: { status: "observed", steps: [], unjudged: [] },
    query: "ran",
    ...turn,
  });
}

describe("turn governance", () => {
  it("records misses of selected canon, shows them once, and summarizes the miss rate", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
    // Without an index nothing is recorded, so absence never reads as zero misses.
    await stop({ root, session: "ses_a", turnKey: "evt_zero", at: "2026-11-01T00:00:00.000Z" });
    expect(await readTurnGovernance(root)).toBeNull();

    await storeGoverningIndex(root, governingNames(index));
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
        unjudged: [],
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
      codePathCount: 2,
      namedPathCount: 2,
      // The counts began two hours ago, so they say so instead of reading as seven days.
      countedSince: "2026-11-01T01:00:00.000Z",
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
    await storeGoverningIndex(root, governingNames(index));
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
      "Lervo check: an earlier turn of this session changed apps/cli/src/upgrade.ts, which canon names, without a knowledge query. Run lervo knowledge query for the change before building on it.",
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
    // A change no canon names counts in neither the query share nor the miss share; ADR-0862 asks
    // its author to name it instead.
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
    expect(pendingTurnGovernance(state, "ses_c")?.line).toBe(
      "Lervo check: No governing document names packages/x/src/a.ts, which an earlier turn of this session changed. Name each as its full repository path in inline code or a link, in the canonical document whose rule it carries out, such as docs/decisions/0001-upgrade.md, docs/specifications/cli.md; a file no rule is about needs no name.",
    );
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
      codePathCount: 3,
      namedPathCount: 2,
      countedSince: "2026-11-01T01:00:00.000Z",
    });
  });

  it("shows a session only its own check and never lets another session's Stop clear it (pli_a0dcee25)", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
    await storeGoverningIndex(root, governingNames(index));
    await stop({ root, session: "ses_a", turnKey: "evt_a", at: "2026-11-01T01:00:00.000Z" });
    // Another session's Stop that missed nothing leaves the first session's check in place.
    await stop({
      root,
      session: "ses_b",
      turnKey: "evt_b",
      steps: { status: "observed", steps: [read(...UPGRADE_CANON)], unjudged: [] },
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
      "an earlier turn of this session changed apps/cli/src/upgrade.ts",
    );
    expect(state!.turns.map((turn) => turn.turnKey)).toEqual(["evt_a", "evt_b", "evt_c"]);
  });

  it("keeps both sessions' checks when their Stops overlap, and a shown mark beside an overlapping Stop (Orin, #1834)", async () => {
    const overlap = (root: string, session: string, at: string) =>
      stop({ root, session, turnKey: `evt_${session}`, at });
    for (let round = 0; round < 8; round += 1) {
      const root = await mkdtemp(join(tmpdir(), "lervo-governance-"));
      await storeGoverningIndex(root, governingNames(index));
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

    await storeGoverningIndex(root, governingNames(index));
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

  // pli_563773e2: each Stop writes the whole file, so counts that did not read were written over.
  it.each([
    ["size", JSON.stringify({ schemaVersion: 3, turns: [], pad: "x".repeat(4 * 1024 * 1024) })],
    ["json", '{"schemaVersion":3,"turns":['],
    ["shape", '{"schemaVersion":4,"turns":[{"turnKey":"evt_kept"}],"pending":[]}'],
  ])("keeps counts that do not read by %s when the next Stop writes", async (reason, text) => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-unread-"));
    await storeGoverningIndex(root, governingNames(index));
    const file = join(root, ".lervo/state/turn-governance.json");
    await writeFile(file, text);
    await stop({ root, session: "ses_a", turnKey: "evt_one", at: "2026-11-01T01:00:00.000Z" });
    expect((await readTurnGovernance(root))!.turns.map(({ turnKey }) => turnKey)).toEqual([
      "evt_one",
    ]);
    const records = await inspectSetAsidePrivateRecords(root, new Date());
    expect(records).toEqual([
      expect.objectContaining({ path: ".lervo/state/turn-governance.json", reason }),
    ]);
    expect(await readFile(join(root, records[0]!.keptAt), "utf8")).toBe(text);
  });

  it("finds changed code paths no canon names and says where to name them (ADR-0862)", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-names-"));
    await storeGoverningIndex(root, governingNames(index));
    await stop({
      root,
      session: "ses_a",
      turnKey: "evt_names",
      changedPaths: ["apps/cli/src/upgrade.ts", "apps/cli/src/other.ts", "packages/x/src/a.ts"],
      steps: {
        status: "observed",
        steps: [{ kind: "read", paths: UPGRADE_CANON.map((path) => join(root, path)) }],
        unjudged: [],
      },
      at: "2026-11-01T01:00:00.000Z",
      checkout: root,
    });
    const state = await readTurnGovernance(root);
    expect(state!.turns.at(-1)).toMatchObject({ codePathCount: 3, namedPathCount: 1 });
    // `apps/cli/` is named below the top level, so its document is where to name the file; a
    // path only a top-level convention or nothing names points at the canon the turn selected.
    expect(state!.pending).toMatchObject([
      {
        missed: [],
        unnamed: ["apps/cli/src/other.ts", "packages/x/src/a.ts"],
        nameIn: ["docs/specifications/cli.md", "docs/decisions/0001-upgrade.md"],
      },
    ]);
    expect(pendingTurnGovernance(state, "ses_a")?.line).toBe(
      "Lervo check: No governing document names apps/cli/src/other.ts, packages/x/src/a.ts, which an earlier turn of this session changed. Name each as its full repository path in inline code or a link, in the canonical document whose rule it carries out, such as docs/specifications/cli.md, docs/decisions/0001-upgrade.md; a file no rule is about needs no name.",
    );
  });

  it("asks an unshown unnamed path again with the session's next check, until canon names it", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-carried-"));
    await storeGoverningIndex(root, governingNames(index));
    const turn = (turnKey: string, minute: string, changedPaths: string[]) =>
      stop({
        root,
        session: "ses_a",
        turnKey,
        changedPaths,
        selectedPaths: [],
        at: `2026-11-01T01:${minute}:00.000Z`,
        checkout: root,
      });
    await turn("evt_first", "00", ["packages/x/src/a.ts"]);
    await turn("evt_second", "01", ["packages/x/src/b.ts"]);
    let state = await readTurnGovernance(root);
    expect(state!.pending.map((entry) => entry.unnamed)).toEqual([
      ["packages/x/src/b.ts", "packages/x/src/a.ts"],
    ]);
    // Asking again counts the path in no other turn.
    expect(state!.turns.map((entry) => entry.codePathCount)).toEqual([1, 1]);

    const names = governingNames(index);
    await storeGoverningIndex(root, {
      ...names,
      "docs/specifications/cli.md": [
        ...names["docs/specifications/cli.md"]!,
        "packages/x/src/a.ts",
      ],
    });
    await turn("evt_third", "02", ["packages/x/src/c.ts"]);
    state = await readTurnGovernance(root);
    expect(state!.pending[0]!.unnamed).toEqual(["packages/x/src/c.ts", "packages/x/src/b.ts"]);

    // Once shown, the author has been asked, so the next check asks only for its own turn.
    const pendingAt = pendingTurnGovernance(state, "ses_a")!.pendingAt;
    await markTurnGovernanceShown(root, "ses_a", pendingAt, "2026-11-01T01:03:00.000Z");
    await turn("evt_fourth", "04", ["packages/x/src/d.ts"]);
    state = await readTurnGovernance(root);
    expect(state!.pending[0]!.unnamed).toEqual(["packages/x/src/d.ts"]);
  });

  it("keeps a session's newer check when an earlier turn is settled after it", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-late-"));
    await storeGoverningIndex(root, governingNames(index));
    await stop({ root, session: "ses_a", turnKey: "evt_new", at: "2026-11-01T01:05:00.000Z" });
    await stop({ root, session: "ses_a", turnKey: "evt_late", at: "2026-11-01T01:00:00.000Z" });
    const state = await readTurnGovernance(root);
    expect(state!.turns.map((entry) => entry.turnKey)).toEqual(["evt_new", "evt_late"]);
    expect(state!.pending.map((entry) => entry.turnKey)).toEqual(["evt_new"]);
  });

  it("counts a name the turn itself wrote into canon before the index sees it (ADR-0862)", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-in-turn-"));
    await storeGoverningIndex(root, governingNames(index));
    const write = async (path: string, content: string) => {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), content);
    };
    // An edited canonical document names one path in inline code, a new one links another, a new
    // document outside every declared folder names a third (ADR-1023), and a new roadmap names a
    // fourth, which governs nothing.
    await write(
      "docs/specifications/cli.md",
      "Everything under `apps/cli/`; `apps/cli/src/a.ts`.\n",
    );
    await write("docs/specifications/new.md", "See [the store](../../apps/cli/src/b.ts#L3).\n");
    await write("notes/plan.md", "Keep `apps/cli/src/d.ts` small.\n");
    await write("docs/roadmap/next.md", "Delivered in `apps/cli/src/c.ts`.\n");
    await stop({
      root,
      session: "ses_a",
      turnKey: "evt_in_turn",
      changedPaths: [
        "apps/cli/src/a.ts",
        "apps/cli/src/b.ts",
        "apps/cli/src/c.ts",
        "apps/cli/src/d.ts",
        "docs/specifications/cli.md",
        "docs/specifications/new.md",
        "notes/plan.md",
        "docs/roadmap/next.md",
      ],
      selectedPaths: ["docs/specifications/cli.md"],
      at: "2026-11-01T01:00:00.000Z",
      checkout: root,
    });
    const state = await readTurnGovernance(root);
    expect(state!.turns.at(-1)).toMatchObject({ codePathCount: 4, namedPathCount: 3 });
    expect(state!.pending).toMatchObject([{ unnamed: ["apps/cli/src/c.ts"] }]);
    // From a checkout that does not hold the edited canon, only the index counts.
    await stop({
      root,
      session: "ses_b",
      turnKey: "evt_without_checkout",
      changedPaths: ["apps/cli/src/a.ts", "docs/specifications/cli.md"],
      selectedPaths: [],
      at: "2026-11-01T02:00:00.000Z",
    });
    expect((await readTurnGovernance(root))!.turns.at(-1)).toMatchObject({
      codePathCount: 1,
      namedPathCount: 0,
    });
    expect(
      turnGovernanceSummary(await readTurnGovernance(root), new Date("2026-11-01T03:00:00.000Z")),
    ).toMatchObject({ codePathCount: 5, namedPathCount: 3 });
  });

  it("takes no name from a document that does not govern and asks none of a generated path (Bora, pli_a512616f)", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-not-canon-"));
    await storeGoverningIndex(root, governingNames(index));
    const write = async (path: string, content: string) => {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), content);
    };
    // A superseded decision the index already read, a new superseded one, and new evidence each
    // name a path; none governs, so none names it. A release intent carries no rule to name.
    await write(
      "docs/decisions/0000-old.md",
      "---\nstatus: superseded\n---\n# Old\n\n`apps/cli/src/d.ts`\n",
    );
    await write(
      "docs/decisions/0002-gone.md",
      "---\nstatus: superseded\n---\n# Gone\n\n`apps/cli/src/e.ts`\n",
    );
    await write("docs/evidence/probe.md", "Measured `apps/cli/src/f.ts`.\n");
    const changedPaths = [
      ".changes/relint_one.yaml",
      "apps/cli/src/d.ts",
      "apps/cli/src/e.ts",
      "apps/cli/src/f.ts",
      "docs/decisions/0000-old.md",
      "docs/decisions/0002-gone.md",
      "docs/evidence/probe.md",
    ];
    await stop({
      root,
      session: "ses_a",
      turnKey: "evt_not_canon",
      changedPaths,
      selectedPaths: [],
      at: "2026-11-01T01:00:00.000Z",
      checkout: root,
    });
    const state = await readTurnGovernance(root);
    expect(state!.turns.at(-1)).toMatchObject({ codePathCount: 3, namedPathCount: 0 });
    expect(state!.pending).toMatchObject([
      { unnamed: ["apps/cli/src/d.ts", "apps/cli/src/e.ts", "apps/cli/src/f.ts"] },
    ]);
    // A policy that cannot be read leaves the code counts unknown, never every path counted.
    await write(".lervo/knowledge/policy.yaml", "exclude: [\n");
    await stop({
      root,
      session: "ses_b",
      turnKey: "evt_policy_unread",
      changedPaths,
      selectedPaths: [],
      at: "2026-11-01T02:00:00.000Z",
      checkout: root,
    });
    const last = (await readTurnGovernance(root))!.turns.at(-1)!;
    expect(last).toMatchObject({ turnKey: "evt_policy_unread", changedCount: 7 });
    expect(last).not.toHaveProperty("codePathCount");
    expect(last).not.toHaveProperty("namedPathCount");
  });

  it("leaves the code counts unknown when the layout of the checkout cannot be read (ADR-1023)", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-layout-unread-"));
    await storeGoverningIndex(root, governingNames(index));
    const write = async (path: string, content: string) => {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), content);
    };
    await write("notes/plan.md", "Keep `apps/cli/src/d.ts` small.\n");
    const turn = (turnKey: string, at: string) =>
      stop({
        root,
        session: "ses_a",
        turnKey,
        changedPaths: ["apps/cli/src/c.ts", "apps/cli/src/d.ts", "notes/plan.md"],
        selectedPaths: [],
        at,
        checkout: root,
      });
    await turn("evt_read", "2026-11-01T01:00:00.000Z");
    let state = (await readTurnGovernance(root))!;
    expect(state.turns.at(-1)).toMatchObject({ codePathCount: 2, namedPathCount: 1 });
    expect(state.pending).toMatchObject([{ unnamed: ["apps/cli/src/c.ts"] }]);
    // The policy still reads, so only which documents govern is unknown.
    await write(".lervo/knowledge/document-layout.yaml", "roles: [\n");
    await turn("evt_unread", "2026-11-01T02:00:00.000Z");
    state = (await readTurnGovernance(root))!;
    expect(state.turns.at(-1)).toMatchObject({ turnKey: "evt_unread", changedCount: 3 });
    expect(state.turns.at(-1)).not.toHaveProperty("codePathCount");
    expect(state.turns.at(-1)).not.toHaveProperty("namedPathCount");
    // The path asked before stays asked, and the turn whose names are unknown asks none of its own.
    expect(state.pending).toMatchObject([{ unnamed: ["apps/cli/src/c.ts"] }]);
    // The turn keeps why, the seven-day counts hold it, and the next prompt names the file to correct.
    expect(state.turns.at(-1)).toMatchObject({ codePathsUnknown: "document_layout_unreadable" });
    expect(turnGovernanceSummary(state, new Date("2026-11-01T03:00:00.000Z"))).toMatchObject({
      codePathCount: 2,
      codePathsUnknownTurnCount: 1,
    });
    const shown = pendingTurnGovernance(state, "ses_a")!.line;
    expect(shown).toContain("document_layout_unreadable: Lervo could not check");
    expect(shown).toContain(".lervo/knowledge/document-layout.yaml");
    // A knowledge policy that does not read has its own reason.
    await write(".lervo/knowledge/policy.yaml", "documentFreshness: [\n");
    await turn("evt_policy", "2026-11-01T02:30:00.000Z");
    state = (await readTurnGovernance(root))!;
    expect(state.turns.at(-1)).toMatchObject({ codePathsUnknown: "knowledge_policy_unreadable" });
    expect(pendingTurnGovernance(state, "ses_a")!.line).toContain(".lervo/knowledge/policy.yaml");
  });

  it("resolves relative links to repository paths and skips external or escaping ones", () => {
    expect([
      ...linkTargets(
        "[a](../../apps/x.ts) [b](./c.md#h) [c](https://e.com/y.ts) [d](/abs.ts) [e](../../../out.ts)",
        "docs/specs/one.md",
      ),
    ]).toEqual(["apps/x.ts", "docs/specs/c.md"]);
  });
});
