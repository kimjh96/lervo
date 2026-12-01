import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { PlanItem, PlanLedger } from "@lervo/repository-knowledge";
import { beforeAll, describe, expect, it } from "vitest";

import { createAgentMemoryEvidenceCheck } from "../src/agent-memory-evidence.js";
import type { Runner } from "../src/knowledge-publication-github-cli.js";

const execute = promisify(execFile);

let root = "";
let commit = "";
const done = `pli_${"d".repeat(24)}`;
const open = `pli_${"0".repeat(24)}`;

beforeAll(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-memory-evidence-"));
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  await writeFile(resolve(root, "README.md"), "# Fixture\n");
  await git("add", "README.md");
  await git("commit", "-q", "-m", "fixture");
  await git("tag", "v0.78.0");
  commit = (await git("rev-parse", "HEAD")).stdout.trim();
  return () => rm(root, { recursive: true, force: true });
});

function item(itemId: string, state: PlanItem["state"]): PlanItem {
  return {
    itemId,
    parentId: null,
    kind: "task",
    title: "Fixture",
    state,
    source: { kind: "agent" },
    capturedAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    closed: null,
  } as unknown as PlanItem;
}

const ledger = {
  items: new Map([
    [done, item(done, "done")],
    [open, item(open, "open")],
  ]),
} as unknown as PlanLedger;

/** `gh api` answering for pull requests 1 (open), 2 (merged), and 3 (closed unmerged). */
const gh: Runner = async (args) => {
  const path = args[1] ?? "";
  const answers: Record<string, string> = {
    "repos/o/r/pulls/1": "open\tfalse\n",
    "repos/o/r/pulls/2": "closed\ttrue\n",
    "repos/o/r/pulls/3": "closed\tfalse\n",
    "repos/o/r": "o/r\n",
  };
  const answer = answers[path];
  if (answer !== undefined) return answer;
  if (path.startsWith("repos/down/"))
    throw Object.assign(new Error("gh"), { code: 1, stderr: "error connecting to api.github.com" });
  throw Object.assign(new Error("gh"), { code: 1, stderr: "HTTP 404: Not Found" });
};

function check() {
  return createAgentMemoryEvidenceCheck({ repositoryRoot: root, readPlanLedger: () => ledger, gh });
}

describe("agent memory evidence (ADR-0693)", () => {
  it("verifies commits, tags, and files in the checkout, and misses what is not there", async () => {
    const verify = check();
    expect(await verify({ kind: "commit", sha: commit.slice(0, 9) }, "result")).toEqual({
      verdict: "verified",
    });
    expect(await verify({ kind: "commit", sha: "abcdef1234" }, "result")).toEqual({
      verdict: "missing",
    });
    expect(await verify({ kind: "tag", name: "v0.78.0" }, "result")).toEqual({
      verdict: "verified",
    });
    expect(await verify({ kind: "tag", name: "v9.9.9" }, "result")).toEqual({ verdict: "missing" });
    const digest = `sha256:${createHash("sha256").update("# Fixture\n").digest("hex")}`;
    expect(await verify({ kind: "file", path: "README.md", sha256: digest }, "decision")).toEqual({
      verdict: "verified",
    });
    expect(await verify({ kind: "file", path: "../outside", sha256: digest }, "decision")).toEqual({
      verdict: "missing",
    });
  });

  it("takes only a done plan item and an open or merged pull request as showing a result", async () => {
    const verify = check();
    expect(await verify({ kind: "plan_item", itemId: done }, "result")).toEqual({
      verdict: "verified",
    });
    expect(await verify({ kind: "plan_item", itemId: open }, "result")).toEqual({
      verdict: "missing",
    });
    expect(await verify({ kind: "plan_item", itemId: open }, "commitment")).toEqual({
      verdict: "verified",
    });
    const pr = (number: number) => ({ kind: "pull_request" as const, repository: "o/r", number });
    expect(await verify(pr(1), "result")).toEqual({ verdict: "verified" });
    expect(await verify(pr(2), "result")).toEqual({ verdict: "verified" });
    expect(await verify(pr(3), "result")).toEqual({ verdict: "missing" });
    expect(await verify(pr(3), "decision")).toEqual({ verdict: "verified" });
    expect(await verify(pr(4), "result")).toEqual({ verdict: "missing" });
  });

  it("says when the forge cannot answer, never that the evidence holds", async () => {
    const verified = await check()(
      { kind: "pull_request", repository: "down/r", number: 1 },
      "result",
    );
    expect(verified).toMatchObject({ verdict: "unverified" });
  });
});
