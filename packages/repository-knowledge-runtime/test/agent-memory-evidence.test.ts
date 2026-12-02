import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { PlanItem, PlanLedger } from "@lervo/repository-knowledge";
import { beforeAll, describe, expect, it } from "vitest";

import { createAgentMemoryEvidenceCheck } from "../src/agent-memory-evidence.js";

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

function check() {
  return createAgentMemoryEvidenceCheck({ repositoryRoot: root, readPlanLedger: () => ledger });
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

  it("takes only a done plan item as showing a result", async () => {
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
  });

  it("checks no pull request, and asks no forge about one (ADR-0700)", async () => {
    const pr = { kind: "pull_request" as const, repository: "o/r", number: 1 };
    for (const kind of ["result", "decision"] as const)
      expect(await check()(pr, kind)).toEqual({
        verdict: "unverified",
        reason: "pull_request_not_checked",
      });
  });
});
