// One repository as the agents' checkout and the background's own worktree of it (ADR-1064).
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { expect } from "vitest";

import {
  confirmDocumentFreshnessSuspicion,
  type DocumentFreshnessConfirmation,
} from "../src/document-freshness-confirmation.js";
import type { DocumentFreshnessFindingV1 } from "../src/document-freshness-contract.js";
import { observeDocumentFreshnessFindings } from "../src/document-freshness-observation.js";
import type {
  DocumentFreshnessSuspectDocument,
  DocumentFreshnessSuspicionSetV1,
} from "../src/document-freshness-suspicion-queue.js";
import { recordDocumentFreshnessSuspicionSet } from "../src/document-freshness-suspicion-store.js";
import { sha256 } from "../src/integrity.js";

export const DOCUMENT = "docs/specs/runtime.md";
export const RUNTIME = "src/runtime.ts";
export const OTHER = "src/other.ts";
export const PARTS = "src/parts";
const STARTED = new Date("2026-12-05T00:00:00.000Z");
export const hour = (hours: number) => new Date(STARTED.getTime() + hours * 60 * 60 * 1000);

const roots: string[] = [];

/** Removes every checkout and view made since; a test file calls it after each test. */
export async function forgetCheckouts(): Promise<void> {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}

export function asking(...targets: string[]): DocumentFreshnessSuspectDocument {
  return {
    documentPath: DOCUMENT,
    summary: false,
    settlement: null,
    reasons: targets.map((target) => ({
      ...{ reason: "path_changed" as const, line: 3, via: null },
      target: `path:${target}`,
    })),
  };
}

/** The targets a finding asks about, each once: two reasons may name one, as ADR-1125 joins them. */
const targetsOf = (finding: DocumentFreshnessFindingV1 | undefined) =>
  finding?.suspicions === undefined
    ? null
    : [...new Set(finding.suspicions.map(({ target }) => target.slice("path:".length)))];

/** The agents' checkout and the background's own worktree of the same repository. */
export async function checkoutAndView() {
  const directory = await mkdtemp(join(tmpdir(), "lervo-answers-"));
  roots.push(directory);
  const root = join(directory, "checkout");
  const view = join(directory, "view");
  await mkdir(root);
  const gitIn =
    (cwd: string) =>
    (...args: string[]) =>
      execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  const git = gitIn(root);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_freshnessanswers" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write(RUNTIME, "export const alive = 1;\n");
  await write(OTHER, "export const other = 1;\n");
  await write(`${PARTS}/one.ts`, "export const one = 1;\n");
  await write(DOCUMENT, `# Runtime\n\nSee \`${RUNTIME}\`, \`${OTHER}\` and \`${PARTS}/\`.\n`);
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  commit("start");
  git("worktree", "add", "-q", "--detach", view, "HEAD");

  /** Moves the view to main and observes there, as the freshness stage does. */
  const observe = async (now: Date) => {
    gitIn(view)("checkout", "-q", "--detach", git("rev-parse", "main"));
    const observed = await observeDocumentFreshnessFindings({
      repositoryRoot: view,
      now,
      agentCheckout: root,
    });
    return {
      answers: observed.suspicionQueue?.answers,
      complete: observed.complete,
      /** The targets asked about, or null when the document has no suspicion. */
      asked: targetsOf(observed.findings.find((finding) => finding.documentPath === DOCUMENT)),
    };
  };
  let sets = 0;
  const record = async (
    where: string,
    set: Partial<DocumentFreshnessSuspicionSetV1>,
    ...documents: DocumentFreshnessSuspectDocument[]
  ) => {
    const occurredAt = set.occurredAt ?? STARTED.toISOString();
    await recordDocumentFreshnessSuspicionSet(where, new Date(occurredAt), {
      schemaVersion: 1,
      suspicionSetId: `kfsus_${String((sets += 1)).padStart(24, "0")}`,
      occurredAt,
      enforcementPoint: "commit_gate",
      changeDigest: sha256(String(sets)),
      baseRevision: git("rev-parse", "main"),
      headRevision: null,
      workId: null,
      truncatedCount: 0,
      documents,
      ...set,
    });
  };
  /** An agent is asked about `targets` in the checkout and answers that the document still holds. */
  const confirm = async (
    now: Date,
    ...targets: string[]
  ): Promise<DocumentFreshnessConfirmation> => {
    await record(root, { occurredAt: now.toISOString() }, asking(...targets));
    const confirmation = await confirmDocumentFreshnessSuspicion({
      ...{ root, documentPath: DOCUMENT, sessionDigest: null, now },
    });
    expect(confirmation).toMatchObject({ status: "confirmed" });
    return confirmation;
  };
  /** The background's own question, as the resident records it. */
  const ask = async (now: Date, ...targets: string[]) =>
    record(
      view,
      {
        occurredAt: now.toISOString(),
        enforcementPoint: "resident",
        headRevision: git("rev-parse", "main"),
      },
      {
        ...asking(...targets),
        settlement: { settlement: "queued", documentHash: null, occurredAt: now.toISOString() },
      },
    );
  return { root, view, git, write, commit, observe, record, confirm, ask };
}
