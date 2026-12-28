import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { withSqliteFileLock } from "@lervo/sqlite-connection";
import { afterEach, describe, expect, it } from "vitest";

import {
  confirmDocumentFreshnessSuspicion,
  type DocumentFreshnessConfirmation,
} from "../src/document-freshness-confirmation.js";
import { observeDocumentFreshnessFindings } from "../src/document-freshness-observation.js";
import { committedPathStates, workingPathStates } from "../src/document-freshness-path-state.js";
import { DOCUMENT_FRESHNESS_SUSPICION_ROOT } from "../src/document-freshness-suspicion-files.js";
import type {
  DocumentFreshnessSuspectDocument,
  DocumentFreshnessSuspicionSetV1,
} from "../src/document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  recordDocumentFreshnessSuspicionSet,
  updateDocumentFreshnessSuspicionSets,
} from "../src/document-freshness-suspicion-store.js";
import { unansweredSuspicions } from "../src/document-freshness-unanswered.js";
import { sha256 } from "../src/integrity.js";

const DOCUMENT = "docs/specs/runtime.md";
const RUNTIME = "src/runtime.ts";
const OTHER = "src/other.ts";
const PARTS = "src/parts";
const STARTED = new Date("2026-12-05T00:00:00.000Z");
const hour = (hours: number) => new Date(STARTED.getTime() + hours * 60 * 60 * 1000);

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function asking(...targets: string[]): DocumentFreshnessSuspectDocument {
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

/** The agents' checkout and the background's own worktree of the same repository. */
async function checkoutAndView() {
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
      asked:
        observed.findings
          .find((finding) => finding.documentPath === DOCUMENT)
          ?.suspicions?.map((reason) => reason.target.slice("path:".length)) ?? null,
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

const viewEntries = async (view: string) =>
  (await readDocumentFreshnessSuspicionSets(view)).flatMap((set) => set.documents);

describe("ADR-1064 an agent's confirmation reaches the background", () => {
  it("answers a question the background recorded after the confirmation, for a change not yet committed then", async () => {
    const repo = await checkoutAndView();
    await repo.observe(hour(0));
    await repo.write(RUNTIME, "export const alive = 2;\n");
    await repo.confirm(hour(1), RUNTIME);
    repo.commit("change the runtime");
    // The resident itself finds the commit: no gate recorded it as checked.
    expect(await repo.observe(hour(2))).toEqual({ answers: "read", complete: true, asked: null });
    expect(await viewEntries(repo.view)).toMatchObject([
      {
        settlement: { settlement: "confirmed", occurredAt: hour(1).toISOString() },
        reasons: [{ target: `path:${RUNTIME}`, answeredAt: hour(1).toISOString() }],
      },
    ]);
  });

  it("tells the caller that the confirmation holds what its paths held", async () => {
    const repo = await checkoutAndView();
    expect(await repo.confirm(hour(1), RUNTIME)).toMatchObject({ confirmedPaths: "recorded" });
  });

  it("asks when nobody confirmed", async () => {
    const repo = await checkoutAndView();
    await repo.observe(hour(0));
    await repo.write(RUNTIME, "export const alive = 2;\n");
    repo.commit("change the runtime");
    expect(await repo.observe(hour(2))).toMatchObject({ asked: [RUNTIME] });
  });

  it("asks again once the target or the document changed after the confirmation", async () => {
    for (const [path, content] of [
      [RUNTIME, "export const alive = 3;\n"],
      [DOCUMENT, `# Runtime\n\nNow see \`${RUNTIME}\`.\n`],
    ] as const) {
      const repo = await checkoutAndView();
      await repo.confirm(hour(1), RUNTIME);
      await repo.write(path, content);
      repo.commit("change after the confirmation");
      await repo.ask(hour(2), RUNTIME);
      expect(await repo.observe(hour(3))).toMatchObject({ asked: [RUNTIME] });
    }
  });

  it("asks again when any file of a confirmed directory changed, was added, or went away", async () => {
    for (const change of ["write", "add", "remove"] as const) {
      const repo = await checkoutAndView();
      await repo.confirm(hour(1), PARTS);
      await repo.ask(hour(2), PARTS);
      expect(await repo.observe(hour(3))).toMatchObject({ asked: null });
      if (change === "write") await repo.write(`${PARTS}/one.ts`, "export const one = 2;\n");
      if (change === "add") await repo.write(`${PARTS}/two.ts`, "export const two = 2;\n");
      if (change === "remove") await rm(resolve(repo.root, PARTS, "one.ts"));
      repo.commit("change the parts");
      await repo.ask(hour(4), PARTS);
      expect(await repo.observe(hour(5))).toMatchObject({ asked: [PARTS] });
    }
  });

  it("answers only the confirmed target, and keeps the answer when the others are asked", async () => {
    const repo = await checkoutAndView();
    await repo.confirm(hour(1), RUNTIME);
    await repo.ask(hour(2), RUNTIME, OTHER);
    expect(await repo.observe(hour(3))).toMatchObject({ asked: [OTHER] });
    expect(await viewEntries(repo.view)).toMatchObject([{ settlement: { settlement: "queued" } }]);
  });

  it("asks about a target reached through a path nobody confirmed", async () => {
    const repo = await checkoutAndView();
    await repo.confirm(hour(1), RUNTIME);
    const [reason] = asking(RUNTIME).reasons;
    const through = { ...asking(), reasons: [{ ...reason!, via: `path:${OTHER}` }] };
    await repo.record(
      repo.view,
      {
        ...{ occurredAt: hour(2).toISOString(), headRevision: repo.git("rev-parse", "main") },
        enforcementPoint: "resident",
      },
      {
        ...through,
        settlement: { settlement: "queued", documentHash: null, occurredAt: hour(2).toISOString() },
      },
    );
    expect(await repo.observe(hour(3))).toMatchObject({ asked: [RUNTIME] });
  });

  it("asks an older question about another target after the newer one was answered", async () => {
    const repo = await checkoutAndView();
    await repo.ask(hour(1), OTHER);
    await repo.ask(hour(2), RUNTIME);
    await repo.confirm(hour(3), RUNTIME);
    expect(await repo.observe(hour(4))).toMatchObject({ asked: [OTHER] });
  });

  it("answers what a confirmation of the removed target covers", async () => {
    const repo = await checkoutAndView();
    await rm(resolve(repo.root, OTHER));
    await repo.confirm(hour(1), OTHER);
    repo.commit("remove the other module");
    await repo.ask(hour(2), OTHER);
    expect(await repo.observe(hour(3))).toMatchObject({ asked: null });
    await repo.write(OTHER, "export const other = 1;\n");
    repo.commit("bring it back");
    await repo.ask(hour(4), OTHER);
    expect(await repo.observe(hour(5))).toMatchObject({ asked: [OTHER] });
  });

  it("keeps the answer after the agents' store dropped the confirmation", async () => {
    const repo = await checkoutAndView();
    await repo.confirm(hour(1), RUNTIME);
    await repo.ask(hour(2), RUNTIME);
    expect(await repo.observe(hour(3))).toMatchObject({ asked: null });
    await updateDocumentFreshnessSuspicionSets(repo.root, hour(4), () => []);
    expect(await repo.observe(hour(5))).toMatchObject({ answers: "read", asked: null });
  });

  it("asks when a confirmation could not say what its targets held", async () => {
    const repo = await checkoutAndView();
    // A changed name with a line break cannot be read back from Git one line at a time.
    await repo.write(`${PARTS}/two\nlines.ts`, "export const two = 2;\n");
    expect(await repo.confirm(hour(1), PARTS)).toMatchObject({ confirmedPaths: "unreadable" });
    expect(await viewEntries(repo.root)).toMatchObject([
      { settlement: { settlement: "confirmed", confirmedPaths: null } },
    ]);
    repo.commit("add the part");
    await repo.ask(hour(2), PARTS);
    expect(await repo.observe(hour(3))).toMatchObject({ asked: [PARTS] });
  });
});

describe("ADR-1064 what the agents' store says about landed turns", () => {
  it("does not check again the commits a turn end checked in the checkout", async () => {
    const repo = await checkoutAndView();
    await repo.observe(hour(0));
    const baseRevision = repo.git("rev-parse", "main");
    await repo.write(RUNTIME, "export const alive = 2;\n");
    const headRevision = repo.commit("change the runtime");
    await repo.record(repo.root, {
      enforcementPoint: "turn_end",
      ...{ baseRevision, headRevision },
      checkedCommits: [headRevision],
    });
    expect(await repo.observe(hour(1))).toMatchObject({ asked: null });
    expect(await viewEntries(repo.view)).toEqual([]);
  });

  it("asks what a landed turn left open once its grace passed, until it is confirmed", async () => {
    const repo = await checkoutAndView();
    await repo.observe(hour(0));
    const baseRevision = repo.git("rev-parse", "main");
    await repo.write(RUNTIME, "export const alive = 2;\n");
    const headRevision = repo.commit("change the runtime");
    await repo.record(
      repo.root,
      {
        occurredAt: hour(1).toISOString(),
        enforcementPoint: "turn_end",
        ...{ baseRevision, headRevision },
        checkedCommits: [headRevision],
      },
      asking(RUNTIME),
    );
    expect(await repo.observe(hour(2))).toMatchObject({ asked: null });
    expect(await repo.observe(hour(26))).toMatchObject({ asked: [RUNTIME] });
    await repo.confirm(hour(27), RUNTIME);
    expect(await repo.observe(hour(28))).toMatchObject({ asked: null });
    // The turn's own entry holds the answer, so it outlives the confirmation's set.
    await updateDocumentFreshnessSuspicionSets(repo.root, hour(29), (sets) =>
      sets.filter((set) => set.enforcementPoint === "turn_end"),
    );
    expect(await repo.observe(hour(30))).toMatchObject({ asked: null });
  });

  it("leaves out a turn on a branch that did not land and a change nobody committed", async () => {
    const repo = await checkoutAndView();
    await repo.observe(hour(0));
    const baseRevision = repo.git("rev-parse", "main");
    const open = { occurredAt: hour(1).toISOString(), enforcementPoint: "turn_end" as const };
    // The turn ended with its change only in the working tree.
    await repo.record(
      repo.root,
      { ...open, baseRevision, headRevision: baseRevision },
      asking(OTHER),
    );
    repo.git("checkout", "-q", "-b", "work");
    await repo.write(RUNTIME, "export const alive = 2;\n");
    const headRevision = repo.commit("change the runtime");
    await repo.record(repo.root, { ...open, baseRevision, headRevision }, asking(RUNTIME));
    expect(await repo.observe(hour(26))).toMatchObject({ asked: null });
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "land the work", "work");
    expect(await repo.observe(hour(27))).toMatchObject({ asked: [RUNTIME] });
  });

  it("leaves out an unlanded turn although main changed the same path itself", async () => {
    const repo = await checkoutAndView();
    await repo.observe(hour(0));
    const baseRevision = repo.git("rev-parse", "main");
    const turnEnd = {
      ...{ occurredAt: hour(1).toISOString(), baseRevision },
      enforcementPoint: "turn_end" as const,
    };
    repo.git("checkout", "-q", "-b", "work");
    await repo.write(RUNTIME, "export const alive = 2;\n");
    const unlanded = repo.commit("change the runtime on a branch");
    await repo.record(repo.root, { ...turnEnd, headRevision: unlanded }, asking(RUNTIME));
    repo.git("checkout", "-q", "main");
    await repo.write(RUNTIME, "export const alive = 3;\n");
    const checked = repo.commit("change the runtime on main");
    await repo.record(repo.root, { ...turnEnd, headRevision: checked, checkedCommits: [checked] });
    expect(await repo.observe(hour(26))).toEqual({ answers: "read", complete: true, asked: null });
  });
});

describe("ADR-1064 answers the background could not read or keep", () => {
  it("asks and says so when the agents' store cannot be read", async () => {
    const repo = await checkoutAndView();
    await repo.confirm(hour(1), RUNTIME);
    await repo.ask(hour(2), RUNTIME);
    const path = resolve(repo.root, DOCUMENT_FRESHNESS_SUSPICION_ROOT, "sets.json");
    const held = await readFile(path, "utf8");
    await writeFile(path, "not a store");
    expect(await repo.observe(hour(3))).toEqual({
      ...{ answers: "agent_store_unreadable", complete: false },
      asked: [RUNTIME],
    });
    expect(await readFile(path, "utf8")).toBe("not a store");
    await writeFile(path, held);
    expect(await repo.observe(hour(4))).toEqual({ answers: "read", complete: true, asked: null });
  });

  it("keeps every question and says undecided when Git cannot tell what the targets hold", async () => {
    const repo = await checkoutAndView();
    await repo.confirm(hour(1), RUNTIME);
    await repo.ask(hour(2), RUNTIME);
    const reading = await unansweredSuspicions({
      ...{ root: repo.view, head: "0".repeat(40), now: hour(3) },
      own: await readDocumentFreshnessSuspicionSets(repo.view),
      agentStore: { root: repo.root, sets: await readDocumentFreshnessSuspicionSets(repo.root) },
    });
    expect(reading).toMatchObject({
      answers: "undecided",
      queued: [{ document: { documentPath: DOCUMENT } }],
    });
    expect(await viewEntries(repo.view)).toMatchObject([{ settlement: { settlement: "queued" } }]);
  });

  it("uses an answer it cannot write and says it was not kept", async () => {
    const repo = await checkoutAndView();
    await repo.observe(hour(0));
    await repo.confirm(hour(1), RUNTIME);
    await repo.ask(hour(2), RUNTIME);
    let release!: () => void;
    const held = withSqliteFileLock(
      resolve(repo.view, DOCUMENT_FRESHNESS_SUSPICION_ROOT, "store.lock"),
      () => new Promise<void>((done) => (release = done)),
    );
    await new Promise((done) => setTimeout(done, 50));
    expect(await repo.observe(hour(3))).toEqual({
      ...{ answers: "not_kept", complete: true },
      asked: null,
    });
    release();
    await held;
    expect(await viewEntries(repo.view)).toMatchObject([{ settlement: { settlement: "queued" } }]);
    expect(await repo.observe(hour(4))).toMatchObject({ answers: "read", asked: null });
  });
});

it("reads the same states from the working tree and from its commit, for more paths than one command takes", async () => {
  const repo = await checkoutAndView();
  const paths = Array.from({ length: 300 }, (_, index) => `src/many/${index}.ts`);
  for (const path of paths) await repo.write(path, `export const path = "${path}";\n`);
  const before = await workingPathStates(repo.root, paths);
  expect(new Set(before.map(({ state }) => state)).size).toBe(paths.length);
  expect(await committedPathStates(repo.root, repo.commit("add many files"), paths)).toEqual(
    before,
  );
});
