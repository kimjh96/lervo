import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isSqliteLockContention } from "@lervo/sqlite-connection";
import { afterEach, describe, expect, it } from "vitest";

import { checkDocumentFreshnessAtCommit } from "../src/document-freshness-commit-check.js";
import {
  documentFreshnessCommitSuspicions,
  type DocumentFreshnessMergeSides,
} from "../src/document-freshness-commit-gate.js";
import { confirmDocumentFreshnessSuspicion } from "../src/document-freshness-confirmation.js";
import { defaultDocumentFreshnessPolicy } from "../src/document-freshness-contract.js";
import {
  documentFreshnessCheckoutDigest,
  documentFreshnessKind,
} from "../src/document-freshness-kind.js";
import { documentFreshnessNotice } from "../src/document-freshness-notice.js";
import { openSuspicions, raisedRevisions } from "../src/document-freshness-joined-suspicion.js";
import {
  openDocumentFreshnessSuspicions,
  queuedDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspicionSetV1,
} from "../src/document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  updateDocumentFreshnessSuspicionSets,
} from "../src/document-freshness-suspicion-store.js";
import { readDocumentFreshnessUncheckedChanges } from "../src/document-freshness-unchecked-store.js";
import type { DocumentFreshnessSuspicion } from "../src/document-freshness-suspicion.js";
import { RELATION_WEB_STATE_PATH, writeRelationWebStore } from "../src/relation-web-store.js";
import { buildRelationWeb } from "../src/relation-web.js";

const documents: Record<string, string> = {
  "README.md": [
    "# Lervo",
    "",
    "Read [the system](docs/architecture/system.md) and [the vision](docs/product/vision.md).",
    "Execution is in [execution](docs/specifications/execution.md).",
    "Contributors read [AGENTS.md](AGENTS.md).",
  ].join("\n"),
  "AGENTS.md": "# Agents\n\nSee [the roadmap](docs/roadmap/v0.md).\n",
  "docs/product/vision.md": "# Vision\n\nSee [the roadmap](../roadmap/v0.md).\n",
  "docs/specifications/execution.md": "# Execution\n\nSee [the vision](../product/vision.md).\n",
  "docs/architecture/system.md":
    "# System\n\nThe Hub follows [ADR-0688](../decisions/0688-hub.md) and runs `packages/hub/src/server.ts`.\n",
  "docs/roadmap/v0.md": "# Roadmap\n\nShip it.\n",
  "docs/decisions/0688-hub.md": "# ADR-0688: Hub\n\nStatus: `accepted`\n",
};
const files = [...Object.keys(documents), "packages/hub/src/server.ts"];
const recordRoots = defaultDocumentFreshnessPolicy.recordRoots;

function web(contents: Record<string, string> = documents) {
  return buildRelationWeb({
    documents: Object.entries(contents).map(([path, content]) => ({
      path,
      content,
      role: "canonical_documents",
    })),
    trackedFiles: [...Object.keys(contents), "packages/hub/src/server.ts"],
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: [],
    observedRevision: "a".repeat(40),
  }).web;
}

function commit(
  stagedPaths: string[],
  deleted: string[] = [],
  merge?: DocumentFreshnessMergeSides,
) {
  const stored = web();
  return documentFreshnessCommitSuspicions({
    web: stored,
    stagedPaths,
    merge,
    exists: (path) => !deleted.includes(path),
    kindOf: (path) =>
      documentFreshnessKind({
        path,
        recordRoots,
        historical: stored.documents.get(path)?.historical ?? false,
        toolGenerated: false,
      }),
    summaryMinimumAreas: 4,
  });
}

const paths = (suspicions: readonly DocumentFreshnessSuspicion[]) =>
  suspicions.map((item) => item.documentPath);

describe("ADR-0716 commit gate", () => {
  it("lists what a staged code change names and treats a staged living document as updated", () => {
    expect(paths(commit(["packages/hub/src/server.ts"]))).toEqual(["docs/architecture/system.md"]);
    expect(commit(["packages/hub/src/server.ts", "docs/architecture/system.md"])).toEqual([]);
  });

  it("names a removal and the summary that links the document it makes suspect", () => {
    const suspicions = commit(["packages/hub/src/server.ts"], ["packages/hub/src/server.ts"]);
    expect(paths(suspicions)).toEqual(["README.md", "docs/architecture/system.md"]);
    expect(suspicions[0]).toMatchObject({ summary: true });
  });

  it("asks about what a merge brought in only of documents this side wrote", () => {
    const [server, system] = ["packages/hub/src/server.ts", "docs/architecture/system.md"];
    const asked = (merge: Omit<DocumentFreshnessMergeSides, "editedHere">) =>
      paths(commit([server, "notes.txt"], [], { ...merge, editedHere: ["notes.txt"] }));
    // The other side checked its change against the document as this side still has it.
    expect(asked({ broughtIn: [server], writtenHere: ["notes.txt"] })).toEqual([]);
    expect(asked({ broughtIn: [server], writtenHere: ["notes.txt", system] })).toEqual([system]);
    // The resolution changed the file, so it is this commit's own.
    expect(asked({ broughtIn: ["notes.txt"], writtenHere: [server] })).toEqual([system]);
    // Both sides changed the file and this side wrote the document: it is named once.
    expect(asked({ broughtIn: [], writtenHere: [server, system] })).toEqual([system]);
  });

  it("counts a document as updated in a merge only when the merge's author edited it", () => {
    const [server, system] = ["packages/hub/src/server.ts", "docs/architecture/system.md"];
    const asked = (merge: DocumentFreshnessMergeSides) =>
      paths(commit([server, system], [], merge));
    const both = { broughtIn: [server], writtenHere: [system] };
    expect(asked({ ...both, editedHere: [] })).toEqual([system]);
    expect(asked({ ...both, editedHere: [system] })).toEqual([]);
    // The other side's document, beside a file this merge resolved.
    const theirs = { broughtIn: [system], writtenHere: [server] };
    expect(asked({ ...theirs, editedHere: [server] })).toEqual([system]);
    // Edited back to this side's version, it holds no word of the other side's change.
    const kept = { broughtIn: [server], writtenHere: [system], editedHere: [system] };
    expect(paths(commit([server], [], kept))).toEqual([system]);
  });

  it("lists nothing for a new record's Supersedes header, which the turn end handles", () => {
    expect(commit(["docs/decisions/0694-retire.md"])).toEqual([]);
  });

  it("says nothing about the summary set when a README edit leaves 3 areas", () => {
    // The stored web is the one before the commit; the turn end reports the departure.
    expect(commit(["README.md"])).toEqual([]);
  });
});

describe("ADR-0716 freshness notice", () => {
  const suspicion = (documentPath: string, summary: boolean, reason = "path_changed") =>
    ({
      documentPath,
      summary,
      reasons: [{ reason, target: "path:packages/a/", line: 4, via: null }],
    }) as DocumentFreshnessSuspicion;

  it("lists summaries first, at most eight, and counts the rest", () => {
    const notice = documentFreshnessNotice(
      [
        ...Array.from({ length: 9 }, (_, index) => suspicion(`docs/${index}.md`, false)),
        suspicion("README.md", true),
      ],
      "this commit",
    )!;
    const lines = notice.split("\n");
    expect(lines[0]).toBe(
      "Lervo: this commit changes what 10 living documents name. Update them in this work, or confirm each still holds.",
    );
    expect(lines[1]).toBe("  README.md:4  names packages/a/, which this commit changes");
    expect(lines).toContain("  and 2 more");
    expect(lines.at(-1)).toBe(
      "  lervo knowledge freshness confirm <path>  ·  lervo knowledge freshness suspects",
    );
  });

  it("makes no notice for target_amended alone", () => {
    expect(
      documentFreshnessNotice([suspicion("docs/a.md", false, "target_amended")], "this commit"),
    ).toBeNull();
  });
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function checkout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-commit-gate-"));
  roots.push(root);
  for (const path of files) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), documents[path] ?? "export {};\n");
  }
  return root;
}

async function storeWeb(root: string): Promise<void> {
  await mkdir(resolve(root, ".lervo/state"), { recursive: true });
  writeRelationWebStore(
    resolve(root, RELATION_WEB_STATE_PATH),
    web(),
    "2026-12-04T00:00:00.000Z",
    "keep",
  );
}

describe("ADR-0716 commit check", () => {
  const now = new Date("2026-12-04T10:00:00.000Z");

  it("records the suspicions and prints the notice", async () => {
    const root = await checkout();
    await storeWeb(root);
    const checked = await checkDocumentFreshnessAtCommit({
      root,
      stagedPaths: ["packages/hub/src/server.ts"],
      now,
    });
    expect(checked).toMatchObject({ status: "checked" });
    expect(checked.notice).toContain(
      "docs/architecture/system.md:3  names packages/hub/src/server.ts, which this commit changes",
    );
    const [set] = await readDocumentFreshnessSuspicionSets(root);
    expect(set).toMatchObject({
      enforcementPoint: "commit_gate",
      baseRevision: "a".repeat(40),
      headRevision: null,
      documents: [{ documentPath: "docs/architecture/system.md", settlement: null }],
    });
  });

  it("records an unchecked commit when no web is stored or the bound passes, never a pass", async () => {
    const root = await checkout();
    const missing = await checkDocumentFreshnessAtCommit({
      root,
      stagedPaths: ["packages/hub/src/server.ts"],
      now,
    });
    expect(missing).toMatchObject({ status: "unchecked", reasonCode: "relation_web_missing" });
    expect(missing.notice).toBe(
      "Lervo could not check documents for this commit (relation_web_missing); the turn end, else the resident, checks it.",
    );
    await storeWeb(root);
    let tick = 0;
    const late = await checkDocumentFreshnessAtCommit({
      root,
      stagedPaths: ["packages/hub/src/server.ts"],
      now,
      clock: () => (tick += 600),
    });
    expect(late).toMatchObject({ status: "unchecked", reasonCode: "deadline_exceeded" });
    expect(
      (await readDocumentFreshnessUncheckedChanges(root)).map((item) => item.reasonCode),
    ).toEqual(["relation_web_missing", "deadline_exceeded"]);
  });

  it("names the step that ran past the bound, and the checkout", async () => {
    const root = await checkout();
    await storeWeb(root);
    // The clock is read once at the start and once after each step.
    const steps = ["relation_web", "policy", "judgment", "suspicion_sets"];
    for (const [index] of steps.entries()) {
      let reads = 0;
      expect(
        await checkDocumentFreshnessAtCommit({
          root,
          stagedPaths: ["packages/hub/src/server.ts"],
          startRevision: "a".repeat(40),
          now: new Date(now.getTime() + index),
          clock: () => (reads++ > index ? 600 : 0),
        }),
      ).toMatchObject({ status: "unchecked", reasonCode: "deadline_exceeded" });
      // Each step leaves its own record: the same paths from the same start replace the one before.
      const [missed] = await readDocumentFreshnessUncheckedChanges(root);
      expect(missed).toMatchObject({
        failedStep: steps[index],
        checkoutDigest: documentFreshnessCheckoutDigest(root),
      });
    }
    for (const callerStep of [undefined, "staged_paths"] as const) {
      await checkDocumentFreshnessAtCommit({
        root,
        stagedPaths: { reasonCode: "staged_paths_timed_out" },
        now,
        deadlineMs: 0,
        ...(callerStep === undefined ? {} : { callerStep }),
      });
      expect((await readDocumentFreshnessUncheckedChanges(root)).at(-1)).toMatchObject({
        reasonCode: "deadline_exceeded",
        failedStep: callerStep ?? "before_check",
      });
    }
    // A listing that failed is told as that, also when it used up the time.
    const failed = {
      reasonCode: "staged_paths_unavailable",
      failure: "git exited with 128",
    } as const;
    await checkDocumentFreshnessAtCommit({
      root,
      stagedPaths: failed,
      now,
      deadlineMs: 0,
    });
    expect((await readDocumentFreshnessUncheckedChanges(root)).at(-1)).toMatchObject({
      ...failed,
      failedStep: "staged_paths",
    });
    expect(await readDocumentFreshnessSuspicionSets(root)).toEqual([]);
  });

  it("checks a commit that changes no path without reading a web", async () => {
    // No web is stored, so a check that read one would report relation_web_missing.
    const root = await checkout();
    expect(await checkDocumentFreshnessAtCommit({ root, stagedPaths: [], now })).toEqual({
      status: "checked",
      suspicionSetId: null,
      notice: null,
    });
    expect(await readDocumentFreshnessUncheckedChanges(root)).toEqual([]);
  });

  it("reads no stored set when the commit makes nothing suspect", async () => {
    const root = await checkout();
    await storeWeb(root);
    // Four reads of the clock reach the judgment; the bound passes at the fifth, after the sets.
    let reads = 0;
    expect(
      await checkDocumentFreshnessAtCommit({
        root,
        stagedPaths: ["packages/other/src/new.ts"],
        now,
        clock: () => (reads++ > 3 ? 600 : 0),
      }),
    ).toEqual({ status: "checked", suspicionSetId: null, notice: null });
    expect(reads).toBe(4);
  });

  it("records a caller with no time left as past the bound before reading anything", async () => {
    // No web is stored, so a check that read one would report relation_web_missing instead.
    const root = await checkout();
    const late = { reasonCode: "staged_paths_timed_out" } as const;
    for (const stagedPaths of [["packages/hub/src/server.ts"], late])
      expect(
        await checkDocumentFreshnessAtCommit({ root, stagedPaths, now, deadlineMs: 0 }),
      ).toMatchObject({ status: "unchecked", reasonCode: "deadline_exceeded" });
    expect(
      (await readDocumentFreshnessUncheckedChanges(root)).map((item) => item.reasonCode),
    ).toEqual(["deadline_exceeded", "deadline_exceeded"]);
  });

  it("reads the main checkout's web and state for a linked worktree", async () => {
    const main = await checkout();
    const worktree = await checkout();
    await storeWeb(main);
    const checked = await checkDocumentFreshnessAtCommit({
      root: worktree,
      stateRoot: main,
      stagedPaths: ["packages/hub/src/server.ts"],
      now,
    });
    expect(checked).toMatchObject({ status: "checked" });
    expect(await readDocumentFreshnessSuspicionSets(worktree)).toEqual([]);
    expect(await readDocumentFreshnessSuspicionSets(main)).toHaveLength(1);
  });

  it("confirms with the document hash and naming lines, and learns a pointer edge after three", async () => {
    const root = await checkout();
    await storeWeb(root);
    for (let round = 0; round < 3; round++) {
      const at = new Date(now.getTime() + round * 60_000);
      const checked = await checkDocumentFreshnessAtCommit({
        root,
        stagedPaths: ["packages/hub/src/server.ts"],
        now: at,
      });
      expect(checked.notice).not.toBeNull();
      expect(
        await confirmDocumentFreshnessSuspicion({
          root,
          documentPath: "docs/architecture/system.md",
          sessionDigest: "sha256:session",
          now: new Date(at.getTime() + 1_000),
        }),
      ).toMatchObject({ status: "confirmed" });
    }
    const sets = await readDocumentFreshnessSuspicionSets(root);
    expect(sets[0]!.documents[0]!.settlement).toMatchObject({
      settlement: "confirmed",
      sessionDigest: "sha256:session",
      lines: [{ target: "path:packages/hub/src/server.ts" }],
    });
    const fourth = await checkDocumentFreshnessAtCommit({
      root,
      stagedPaths: ["packages/hub/src/server.ts"],
      now: new Date(now.getTime() + 10 * 60_000),
    });
    expect(fourth).toEqual({ status: "checked", suspicionSetId: null, notice: null });
    // An edit to the naming line ends the pointer edge.
    const system = resolve(root, "docs/architecture/system.md");
    await writeFile(system, (await readFile(system, "utf8")).replace("runs", "serves"));
    const edited = await checkDocumentFreshnessAtCommit({
      root,
      stagedPaths: ["packages/hub/src/server.ts"],
      now: new Date(now.getTime() + 11 * 60_000),
    });
    expect(edited.notice).not.toBeNull();
    expect(
      await confirmDocumentFreshnessSuspicion({
        root,
        documentPath: "README.md",
        sessionDigest: null,
        now,
      }),
    ).toEqual({ status: "not_suspect" });
  });
});

describe("ADR-0716 queue settlement edges", () => {
  const set = (
    id: string,
    enforcementPoint: DocumentFreshnessSuspicionSetV1["enforcementPoint"],
    occurredAt: string,
    settlement: DocumentFreshnessSuspicionSetV1["documents"][number]["settlement"],
  ): DocumentFreshnessSuspicionSetV1 => ({
    schemaVersion: 1,
    suspicionSetId: `kfsus_${id.padStart(24, "0")}`,
    enforcementPoint,
    changeDigest: `sha256:${"c".repeat(64)}`,
    baseRevision: null,
    headRevision: null,
    workId: null,
    occurredAt,
    truncatedCount: 0,
    documents: [
      {
        documentPath: "docs/a.md",
        summary: false,
        reasons: [{ reason: "path_changed", target: "path:src/a.ts", line: 2, via: null }],
        settlement,
      },
    ],
  });

  it("never lets an unsettled commit-gate set hide an older queued suspicion", () => {
    const sets = [
      set("1", "resident", "2026-12-01T00:00:00.000Z", {
        settlement: "queued",
        documentHash: null,
        occurredAt: "2026-12-01T00:00:00.000Z",
      }),
      set("2", "commit_gate", "2026-12-03T00:00:00.000Z", null),
    ];
    expect(
      queuedDocumentFreshnessSuspicions(sets, new Date("2026-12-04T00:00:00.000Z")).map(
        (item) => item.suspicionSetId,
      ),
    ).toEqual([sets[0]!.suspicionSetId]);
    expect(openDocumentFreshnessSuspicions(sets).map((item) => item.suspicionSetId)).toEqual([
      sets[1]!.suspicionSetId,
    ]);
  });

  it("keeps a suspicion open when neither a revision nor a settled hash gives the earlier bytes", async () => {
    const suspicions = queuedDocumentFreshnessSuspicions(
      [
        set("3", "resident", "2026-12-01T00:00:00.000Z", {
          settlement: "queued",
          documentHash: null,
          occurredAt: "2026-12-01T00:00:00.000Z",
        }),
      ],
      new Date("2026-12-04T00:00:00.000Z"),
    );
    expect(
      openSuspicions({
        suspicions,
        revisions: await raisedRevisions(tmpdir(), suspicions),
        document: { documentHash: `sha256:${"d".repeat(64)}`, blobNames: [] },
        answered: [],
      }),
    ).toEqual(suspicions);
    expect(suspicions).toHaveLength(1);
  });

  it("keeps the set of every writer that gets the lock, and refuses the others for the lock", async () => {
    const root = await checkout();
    const written = Array.from({ length: 6 }, (_, index) =>
      set(String(index + 10), "turn_end", `2026-12-04T00:00:0${index}.000Z`, null),
    );
    const outcomes = await Promise.allSettled(
      written.map((added) =>
        updateDocumentFreshnessSuspicionSets(root, new Date("2026-12-04T00:00:00.000Z"), (sets) => [
          ...sets,
          added,
        ]),
      ),
    );
    // How many writers get the lock within its wait depends on the host's speed. That none of
    // them loses its set, and that the lock is the only reason another is refused, does not.
    const kept = written.filter((_, index) => outcomes[index]!.status === "fulfilled");
    expect(kept.length).toBeGreaterThan(0);
    const stored = await readDocumentFreshnessSuspicionSets(root);
    expect(stored.map((item) => item.suspicionSetId).sort()).toEqual(
      kept.map((item) => item.suspicionSetId).sort(),
    );
    for (const outcome of outcomes)
      if (outcome.status === "rejected") expect(outcome.reason).toSatisfy(isSqliteLockContention);
  });
});
