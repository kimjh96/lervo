import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { checkDocumentFreshnessAtCommit } from "../src/document-freshness-commit-check.js";
import { confirmDocumentFreshnessSuspicion } from "../src/document-freshness-confirmation.js";
import { recordResidentDocumentFreshnessSuspicions } from "../src/document-freshness-resident-check.js";
import {
  readDocumentFreshnessSuspicionSets,
  updateDocumentFreshnessSuspicionSets,
} from "../src/document-freshness-suspicion-store.js";
import {
  readDocumentFreshnessUncheckedChanges,
  readDocumentFreshnessUncheckedStore,
  recordDocumentFreshnessUncheckedChange,
} from "../src/document-freshness-unchecked-store.js";
import { checkDocumentFreshnessAtTurnEnd } from "../src/document-freshness-turn-end.js";
import {
  documentFreshnessTurnDelta,
  settleDocumentFreshnessTurnEndUnresolved,
} from "../src/document-freshness-unresolved.js";
import { queuedDocumentFreshnessSuspicions } from "../src/document-freshness-suspicion-queue.js";
import { refreshRelationWeb } from "../src/relation-web-refresh.js";
import { readRelationWebStore, RELATION_WEB_STATE_PATH } from "../src/relation-web-store.js";
import { WorkDeadlineExceededError } from "../src/work-deadline.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const now = new Date("2026-12-05T10:00:00.000Z");

async function repository(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "lervo-turn-end-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_turnendcheck" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  for (const [path, content] of Object.entries(files)) await write(path, content);
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const base = commit("start");
  // The stored web describes the checkout before the turn.
  expect((await refreshRelationWeb(root, { commands: [], now })).status).toBe("current");
  const turnEnd = (
    change: {
      authoredPaths: string[];
      createdCommits: string[];
      commitStarts?: { from: string; commit: string }[];
    },
    record = true,
    turnStartedAt = new Date("2026-12-05T09:00:00.000Z"),
  ) =>
    checkDocumentFreshnessAtTurnEnd({
      root,
      change: {
        baseRevision: base,
        headRevision: git("rev-parse", "HEAD"),
        commitStarts: [],
        ...change,
      },
      turnStartedAt,
      sessionDigest: "sha256:session",
      checkoutDigest: "sha256:checkout",
      workId: null,
      now,
      record,
    });
  return { root, git, write, commit, base, turnEnd };
}

const living = {
  "docs/guide.md": "# Guide\n\nThe hub follows [ADR-0001](decisions/0001-old.md).\n",
  "docs/decisions/0001-old.md": "# ADR-0001: Old\n\nStatus: `accepted`\n",
  "src/runtime.ts": "export const alive = true;\n",
  "docs/specs/runtime.md": "# Runtime\n\nSee `src/runtime.ts`.\n",
  "docs/specs/README.md": "# Specs\n\n[Runtime](runtime.md)\n",
};

describe("ADR-0716 turn end", () => {
  it("lists the document a new Supersedes header reaches, which the commit gate cannot see", async () => {
    const repo = await repository(living);
    await repo.write(
      "docs/decisions/0002-new.md",
      "# ADR-0002: New\n\nStatus: `accepted`\nSupersedes: [ADR-0001](0001-old.md)\n",
    );
    repo.git("add", "-A");
    const atCommit = await checkDocumentFreshnessAtCommit({
      root: repo.root,
      stagedPaths: ["docs/decisions/0002-new.md"],
      now,
    });
    expect(atCommit).toEqual({ status: "checked", suspicionSetId: null, notice: null });
    const commit = repo.commit("add ADR-0002");
    const ended = await repo.turnEnd({
      authoredPaths: ["docs/decisions/0002-new.md"],
      createdCommits: [commit],
    });
    expect(ended.status).toBe("checked");
    if (ended.status !== "checked") return;
    expect(ended.suspicions.map((item) => item.documentPath)).toEqual(["docs/guide.md"]);
    expect(ended.blockReason).toContain(
      "docs/guide.md:3  names docs/decisions/0001-old.md, which docs/decisions/0002-new.md supersedes",
    );
  });

  it("reports a README edit that leaves the summary set at the turn end", async () => {
    const repo = await repository({
      "README.md":
        "# Lervo\n\n[V](docs/product/vision.md) [E](docs/specifications/execution.md) [S](docs/architecture/system.md)\n",
      // Links the document the README drops, so the turn leaves nothing unlinked (ADR-1088).
      "docs/product/vision.md": "# Vision\n\n[S](../architecture/system.md)\n",
      "docs/specifications/execution.md": "# Execution\n",
      "docs/architecture/system.md": "# System\n",
    });
    await repo.write(
      "README.md",
      "# Lervo\n\n[V](docs/product/vision.md) [E](docs/specifications/execution.md)\n",
    );
    const commit = repo.commit("trim the README");
    const ended = await repo.turnEnd({ authoredPaths: ["README.md"], createdCommits: [commit] });
    expect(ended).toMatchObject({
      status: "checked",
      blockReason: null,
      summaryNotice: "Lervo: README.md leaves the summary set (3 areas, needs 4).",
    });
    // Nothing blocked, so the session's next turn is told, until the grace period ends.
    const delta = async (at: Date) =>
      (
        await documentFreshnessTurnDelta({
          stateRoot: repo.root,
          root: repo.root,
          sessionDigest: "sha256:session",
          now: at,
        })
      ).summary;
    expect(await delta(now)).toBe("Lervo: README.md leaves the summary set (3 areas, needs 4).");
    expect(await delta(new Date("2026-12-06T10:00:00.000Z"))).toBeNull();
  });

  it("settles documents the turn updated or a confirmation holds, and records every checked commit", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const code = repo.commit("change the runtime");
    const open = await repo.turnEnd({ authoredPaths: ["src/runtime.ts"], createdCommits: [code] });
    expect(open).toMatchObject({ status: "checked" });
    if (open.status !== "checked") return;
    expect(open.suspicions.map((item) => item.documentPath)).toEqual(["docs/specs/runtime.md"]);
    // Updated in the same turn: settled.
    await repo.write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`, now off.\n");
    const docs = repo.commit("update the runtime document");
    const updated = await repo.turnEnd({
      authoredPaths: ["src/runtime.ts", "docs/specs/runtime.md"],
      createdCommits: [code, docs],
    });
    expect(updated).toMatchObject({ status: "checked", suspicions: [], blockReason: null });
    // Confirmed at its current bytes: settled.
    expect(
      await confirmDocumentFreshnessSuspicion({
        root: repo.root,
        documentPath: "docs/specs/runtime.md",
        sessionDigest: "sha256:session",
        now,
      }),
    ).toEqual({ status: "not_suspect" });
    const sets = await readDocumentFreshnessSuspicionSets(repo.root);
    expect(sets.filter((set) => set.enforcementPoint === "turn_end")).toHaveLength(2);
    expect(sets.find((set) => set.documents.length === 0)?.checkedCommits).toEqual([code, docs]);
  });

  it("leaves out a document confirmed during the turn, and asks again in a later turn", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const first = repo.commit("change the runtime");
    await repo.turnEnd({ authoredPaths: ["src/runtime.ts"], createdCommits: [first] });
    expect(
      await confirmDocumentFreshnessSuspicion({
        root: repo.root,
        documentPath: "docs/specs/runtime.md",
        sessionDigest: "sha256:session",
        now,
      }),
    ).toMatchObject({ status: "confirmed" });
    await repo.write("src/runtime.ts", "export const alive = null;\n");
    const second = repo.commit("change the runtime again");
    const ended = await repo.turnEnd({
      authoredPaths: ["src/runtime.ts"],
      createdCommits: [first, second],
    });
    expect(ended).toMatchObject({ status: "checked", suspicions: [], blockReason: null });
    const later = await repo.turnEnd(
      { authoredPaths: ["src/runtime.ts"], createdCommits: [second] },
      true,
      new Date("2026-12-05T11:00:00.000Z"),
    );
    expect(later).toMatchObject({ status: "checked" });
    if (later.status === "checked")
      expect(later.suspicions.map((item) => item.documentPath)).toEqual(["docs/specs/runtime.md"]);
  });

  it("records a turn's unrecorded suspicion already confirmed, outside the session's turn ends (pli_1cef0c26)", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const code = repo.commit("change the runtime");
    const change = {
      baseRevision: repo.base,
      headRevision: code,
      authoredPaths: ["src/runtime.ts"],
      createdCommits: [code],
      commitStarts: [{ from: repo.base, commit: code }],
    };
    const turn = {
      change,
      turnStartedAt: new Date("2026-12-05T09:00:00.000Z"),
      checkoutDigest: "sha256:checkout",
    };
    const confirm = (documentPath: string) =>
      confirmDocumentFreshnessSuspicion({
        root: repo.root,
        documentPath,
        sessionDigest: "sha256:session",
        turn,
        now,
      });
    expect(await confirm("docs/guide.md")).toEqual({ status: "not_suspect" });
    expect(await confirm("docs/specs/runtime.md")).toMatchObject({ status: "confirmed" });
    const [set] = await readDocumentFreshnessSuspicionSets(repo.root);
    expect(set).toMatchObject({
      enforcementPoint: "turn_end",
      workId: null,
      documents: [
        {
          documentPath: "docs/specs/runtime.md",
          settlement: { settlement: "confirmed", sessionDigest: "sha256:session" },
        },
      ],
    });
    expect(set?.sessionDigest).toBeUndefined();
    expect(set?.checkedCommits).toBeUndefined();
    // The declaration's dry check and the first Stop both read the confirmation.
    expect(
      await repo.turnEnd({ authoredPaths: ["src/runtime.ts"], createdCommits: [code] }, false),
    ).toMatchObject({ status: "checked", suspicions: [], blockReason: null });
    expect(
      await settleDocumentFreshnessTurnEndUnresolved({
        stateRoot: repo.root,
        sessionDigest: "sha256:session",
        workId: null,
        now,
      }),
    ).toBe(0);
  });

  it("answers turn_unchecked, never not_suspect, when the turn's change cannot be read (pli_1cef0c26)", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const code = repo.commit("change the runtime");
    // Without its git directory, the checkout has no relation web the turn can be checked against.
    await rename(join(repo.root, ".git"), join(repo.root, ".git-away"));
    const confirmed = await confirmDocumentFreshnessSuspicion({
      root: repo.root,
      documentPath: "docs/specs/runtime.md",
      sessionDigest: "sha256:session",
      turn: {
        change: {
          baseRevision: repo.base,
          headRevision: code,
          authoredPaths: ["src/runtime.ts"],
          createdCommits: [code],
          commitStarts: [{ from: repo.base, commit: code }],
        },
        turnStartedAt: new Date("2026-12-05T09:00:00.000Z"),
        checkoutDigest: "sha256:checkout",
      },
      now,
    });
    expect(confirmed).toEqual({ status: "turn_unchecked", reasonCode: "relation_web_stale" });
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
  });

  it("records why the web could not be brought up to date, within a bound", async () => {
    const repo = await repository(living);
    await rename(join(repo.root, ".git"), join(repo.root, ".git-away"));
    const recorded = async () => (await readDocumentFreshnessUncheckedChanges(repo.root)).at(-1);
    const result = await checkDocumentFreshnessAtTurnEnd({
      root: repo.root,
      change: {
        baseRevision: repo.base,
        headRevision: repo.base,
        authoredPaths: ["src/runtime.ts"],
        createdCommits: [],
        commitStarts: [],
      },
      turnStartedAt: now,
      sessionDigest: "sha256:session",
      checkoutDigest: "sha256:checkout",
      workId: null,
      now,
      record: true,
    });
    expect(result).toMatchObject({ status: "unchecked", reasonCode: "relation_web_stale" });
    const change = await recorded();
    expect(change).toMatchObject({
      reasonCode: "relation_web_stale",
      failedStep: "relation_web",
      failure: expect.stringMatching(/not a git repository/iu) as string,
    });
    await recordDocumentFreshnessUncheckedChange(repo.root, {
      ...change!,
      failure: "x".repeat(2_000),
    });
    expect((await recorded())?.failure).toHaveLength(500);
  });

  it("records deadline_exceeded instead of a set its caller stopped waiting for, and stops before the web", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const code = repo.commit("change the runtime");
    const late = await checkDocumentFreshnessAtTurnEnd({
      root: repo.root,
      change: {
        baseRevision: repo.base,
        headRevision: code,
        authoredPaths: ["src/runtime.ts"],
        createdCommits: [code],
        commitStarts: [{ from: repo.base, commit: code }],
      },
      turnStartedAt: new Date("2026-12-05T09:00:00.000Z"),
      sessionDigest: "sha256:session",
      checkoutDigest: "sha256:checkout",
      workId: null,
      now,
      record: true,
      deadlineAt: performance.now() - 1,
    });
    expect(late).toMatchObject({ status: "unchecked", reasonCode: "deadline_exceeded" });
    // pli_0112a7d7: work its caller abandoned neither rebuilds nor writes the checkout's web.
    expect(
      readRelationWebStore(resolve(repo.root, RELATION_WEB_STATE_PATH))?.observedRevision,
    ).toBe(repo.base);
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "turn_end", reasonCode: "deadline_exceeded" },
    ]);
  });

  it("refreshes no web past its deadline and keeps the stored one", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    await expect(
      refreshRelationWeb(repo.root, { commands: [], now, deadlineAt: performance.now() - 1 }),
    ).rejects.toBeInstanceOf(WorkDeadlineExceededError);
    expect(
      readRelationWebStore(resolve(repo.root, RELATION_WEB_STATE_PATH))?.observedRevision,
    ).toBe(repo.base);
  });

  it("clears only the misses of the commits it checked, and counts them (pli_a46381fb)", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const code = repo.commit("change the runtime");
    const during = "2026-12-05T09:30:00.000Z";
    const miss = (
      changeDigest: string,
      more: Partial<Parameters<typeof recordDocumentFreshnessUncheckedChange>[1]> = {},
    ) =>
      recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "commit_gate",
        changeDigest,
        reasonCode: "deadline_exceeded",
        occurredAt: during,
        checkoutDigest: "sha256:checkout",
        ...more,
      });
    const start = { baseRevision: repo.base };
    const [side, shared, amended] = ["a".repeat(40), "b".repeat(40), "e".repeat(40)];
    await miss("sha256:checked", start);
    // The checked commit replaced one the turn amended, so the starts of both lead to it.
    await miss("sha256:amended", { baseRevision: amended });
    await miss("sha256:before-the-turn", { ...start, occurredAt: "2026-12-05T08:59:59.999Z" });
    const later = new Date(now.getTime() + 1).toISOString();
    await miss("sha256:after-the-turn", { ...start, occurredAt: later });
    await miss("sha256:other-checkout", { ...start, checkoutDigest: "sha256:other" });
    await miss("sha256:other-turn", { ...start, enforcementPoint: "turn_end" });
    await miss("sha256:other-branch", { baseRevision: side });
    // A commit checked and one left on another branch were both made from here.
    await miss("sha256:shared-start", { baseRevision: shared });
    await miss("sha256:no-start");
    const change = {
      authoredPaths: ["src/runtime.ts"],
      createdCommits: [code],
      commitStarts: [
        { from: amended, commit: code },
        { from: repo.base, commit: code },
        { from: side, commit: "c".repeat(40) },
        { from: shared, commit: "d".repeat(40) },
        { from: shared, commit: code },
      ],
    };
    // A dry check records nothing, so it clears nothing either.
    await repo.turnEnd(change, false);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toHaveLength(9);
    expect((await repo.turnEnd(change)).status).toBe("checked");
    const store = await readDocumentFreshnessUncheckedStore(repo.root);
    expect(store.changes.map((item) => item.changeDigest)).toEqual([
      "sha256:before-the-turn",
      "sha256:after-the-turn",
      "sha256:other-checkout",
      "sha256:other-turn",
      "sha256:other-branch",
      "sha256:shared-start",
      "sha256:no-start",
    ]);
    expect(store).toMatchObject({ coveredCount: 2, droppedCount: 0 });
  });

  it("keeps the misses of commits that change the same paths from two starts or checkouts", async () => {
    const repo = await repository(living);
    const miss = (baseRevision: string, checkoutDigest = "sha256:checkout") =>
      recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "commit_gate",
        changeDigest: "sha256:same-paths",
        reasonCode: "deadline_exceeded",
        occurredAt: now.toISOString(),
        checkoutDigest,
        baseRevision,
      });
    await miss("a".repeat(40));
    await miss("b".repeat(40));
    await miss("b".repeat(40), "sha256:other");
    // The same commit tried again is one miss.
    await miss("b".repeat(40));
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toHaveLength(3);
  });

  it("keeps two commits' misses of the same paths apart by time when neither names a start", async () => {
    const repo = await repository(living);
    for (const occurredAt of ["2026-12-05T09:30:00.000Z", "2026-12-05T09:31:00.000Z"])
      await recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "commit_gate",
        changeDigest: "sha256:same-paths",
        reasonCode: "relation_web_missing",
        occurredAt,
        checkoutDigest: "sha256:checkout",
      });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toHaveLength(2);
  });

  it("keeps the misses of one turn in two checkouts, and one for each however often it is tried", async () => {
    const repo = await repository(living);
    for (const checkoutDigest of ["sha256:left", "sha256:ended", "sha256:ended"])
      await recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "turn_end",
        changeDigest: "sha256:turn",
        reasonCode: "deadline_exceeded",
        occurredAt: now.toISOString(),
        checkoutDigest,
      });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toHaveLength(2);
  });

  it("keeps the misses of two turns that started at one revision", async () => {
    const repo = await repository(living);
    for (const changeDigest of ["sha256:one", "sha256:two"])
      await recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "turn_end",
        changeDigest,
        reasonCode: "deadline_exceeded",
        occurredAt: now.toISOString(),
        baseRevision: repo.base,
      });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toHaveLength(2);
  });

  it("lets the resident skip the commits a turn end checked", async () => {
    const repo = await repository(living);
    expect(
      await recordResidentDocumentFreshnessSuspicions({ root: repo.root, head: repo.base, now }),
    ).toEqual({ status: "initialized" });
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const code = repo.commit("change the runtime");
    await repo.turnEnd({ authoredPaths: ["src/runtime.ts"], createdCommits: [code] });
    expect(
      await recordResidentDocumentFreshnessSuspicions({ root: repo.root, head: code, now }),
    ).toEqual({ status: "checked", suspicionSetIds: [] });
    const resident = (await readDocumentFreshnessSuspicionSets(repo.root)).filter(
      (set) => set.enforcementPoint === "resident",
    );
    expect(resident).toEqual([]);
  });

  it("leaves the session's open suspicions unresolved at the second Stop, and records nothing in a dry check", async () => {
    const repo = await repository(living);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const code = repo.commit("change the runtime");
    const dry = await repo.turnEnd(
      { authoredPaths: ["src/runtime.ts"], createdCommits: [code] },
      false,
    );
    expect(dry).toMatchObject({ status: "checked", suspicionSetId: null });
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
    await repo.turnEnd({ authoredPaths: ["src/runtime.ts"], createdCommits: [code] });
    expect(
      await settleDocumentFreshnessTurnEndUnresolved({
        stateRoot: repo.root,
        sessionDigest: "sha256:session",
        workId: "pli_work",
        now,
      }),
    ).toBe(1);
    const [set] = await readDocumentFreshnessSuspicionSets(repo.root);
    expect(set).toMatchObject({
      workId: "pli_work",
      documents: [
        { documentPath: "docs/specs/runtime.md", settlement: { settlement: "unresolved" } },
      ],
    });
  });

  it("settles a document updated after the first Stop, and tells the next turn what stays suspect", async () => {
    const repo = await repository({
      ...living,
      "src/worker.ts": "export const busy = true;\n",
      "docs/specs/worker.md": "# Worker\n\nSee `src/worker.ts`.\n",
    });
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    await repo.write("src/worker.ts", "export const busy = false;\n");
    const code = repo.commit("change the runtime and the worker");
    await repo.turnEnd({
      authoredPaths: ["src/runtime.ts", "src/worker.ts"],
      createdCommits: [code],
    });
    const still = async () =>
      (
        await documentFreshnessTurnDelta({
          stateRoot: repo.root,
          root: repo.root,
          sessionDigest: "sha256:session",
          now,
        })
      ).lines;
    // Before the second Stop nothing is unresolved, so the next turn is told nothing yet.
    expect(await still()).toEqual([]);
    // After the first Stop's block the agent updates one document and leaves the other.
    await repo.write("docs/specs/worker.md", "# Worker\n\nSee `src/worker.ts`, now idle.\n");
    expect(
      await settleDocumentFreshnessTurnEndUnresolved({
        stateRoot: repo.root,
        root: repo.root,
        sessionDigest: "sha256:session",
        workId: null,
        now,
      }),
    ).toBe(1);
    const [set] = await readDocumentFreshnessSuspicionSets(repo.root);
    expect(
      Object.fromEntries(
        set!.documents.map((item) => [item.documentPath, item.settlement?.settlement]),
      ),
    ).toEqual({ "docs/specs/runtime.md": "unresolved", "docs/specs/worker.md": "updated" });
    expect(await still()).toEqual([
      "Lervo: docs/specs/runtime.md is still suspect (names src/runtime.ts); update it in this work or run lervo knowledge freshness confirm docs/specs/runtime.md.",
    ]);
    // Once the grace period ends the queue holds it, and the line drops at the same moment.
    const later = new Date(now.getTime() + 25 * 60 * 60 * 1000);
    expect(
      queuedDocumentFreshnessSuspicions(
        await readDocumentFreshnessSuspicionSets(repo.root),
        later,
      ).map((item) => item.document.documentPath),
    ).toEqual(["docs/specs/runtime.md"]);
    expect(
      await documentFreshnessTurnDelta({
        stateRoot: repo.root,
        root: repo.root,
        sessionDigest: "sha256:session",
        now: later,
      }),
    ).toEqual({ summary: null, lines: [], unlinked: null });
    // Another session is told nothing, and an update in a later turn drops the line.
    expect(
      await documentFreshnessTurnDelta({
        stateRoot: repo.root,
        root: repo.root,
        sessionDigest: "sha256:other",
        now,
      }),
    ).toEqual({ summary: null, lines: [], unlinked: null });
    await repo.write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`, now off.\n");
    expect(await still()).toEqual([]);
  });

  it("tells the next turn the summary change of every checkout the last one ended in", async () => {
    const repo = await repository(living);
    const ended = (digit: string, summaryNotice?: string, occurredAt = now) => ({
      schemaVersion: 1 as const,
      suspicionSetId: `kfsus_${digit.repeat(24)}`,
      enforcementPoint: "turn_end" as const,
      changeDigest: "sha256:change",
      baseRevision: null,
      headRevision: null,
      workId: null,
      occurredAt: occurredAt.toISOString(),
      documents: [],
      truncatedCount: 0,
      sessionDigest: "sha256:session",
      checkoutDigest: `sha256:${digit}`,
      checkedCommits: [],
      ...(summaryNotice === undefined ? {} : { summaryNotice }),
    });
    const summaryOf = async (...sets: ReturnType<typeof ended>[]) => {
      await updateDocumentFreshnessSuspicionSets(repo.root, now, () => sets);
      const { root } = repo;
      const asked = { stateRoot: root, root, sessionDigest: "sha256:session", now };
      return (await documentFreshnessTurnDelta(asked)).summary;
    };
    const [leaves, joins] = ["README.md leaves the summary set.", "docs/a.md joins it."];
    expect(await summaryOf(ended("1", leaves), ended("2"))).toBe(leaves);
    expect(await summaryOf(ended("2"), ended("1", leaves))).toBe(leaves);
    expect(await summaryOf(ended("1", leaves), ended("2", joins))).toBe(`${leaves}\n${joins}`);
    expect(await summaryOf(ended("1", leaves), ended("2", leaves))).toBe(leaves);
    const earlier = new Date(now.getTime() - 1);
    expect(await summaryOf(ended("1", leaves, earlier), ended("2"))).toBeNull();
  });
});
