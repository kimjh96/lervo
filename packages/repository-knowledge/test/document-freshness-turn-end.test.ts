import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { checkDocumentFreshnessAtCommit } from "../src/document-freshness-commit-check.js";
import { confirmDocumentFreshnessSuspicion } from "../src/document-freshness-confirmation.js";
import { recordResidentDocumentFreshnessSuspicions } from "../src/document-freshness-resident-check.js";
import {
  readDocumentFreshnessSuspicionSets,
  readDocumentFreshnessUncheckedChanges,
} from "../src/document-freshness-suspicion-store.js";
import {
  checkDocumentFreshnessAtTurnEnd,
  settleDocumentFreshnessTurnEndUnresolved,
} from "../src/document-freshness-turn-end.js";
import { refreshRelationWeb } from "../src/relation-web-refresh.js";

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
    change: { authoredPaths: string[]; createdCommits: string[] },
    record = true,
    turnStartedAt = new Date("2026-12-05T09:00:00.000Z"),
  ) =>
    checkDocumentFreshnessAtTurnEnd({
      root,
      change: { baseRevision: base, headRevision: git("rev-parse", "HEAD"), ...change },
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
      "docs/product/vision.md": "# Vision\n",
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

  it("records deadline_exceeded instead of a set its caller stopped waiting for", async () => {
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
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "turn_end", reasonCode: "deadline_exceeded" },
    ]);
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
});
