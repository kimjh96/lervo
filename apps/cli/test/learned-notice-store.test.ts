// The learned notice under store authority (ADR-0687): an owner rule written to the knowledge
// store makes no Git commit, so the notice reads the store's rule events beside the commits.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  changeKnowledgeRule,
  planKnowledgeStoreMigration,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";

import { formatLearnedNotice } from "../src/learned-notice-format.js";
import { projectLearnedNotice } from "../src/learned-notice-projection.js";
import { readLearnedNoticeCursor, writeLearnedNoticeCursor } from "../src/learned-notice-state.js";
import { FakeForge, git, ruleId, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-learned-store-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const newRuleId = `rule_${"d".repeat(24)}`;
const newRuleText = `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${newRuleId}\n    authority: explicit_user\n---\n\n# Answer in Korean\n\nRespond to the owner in Korean.\n`;

/** A repository whose owner rule moved to the store, with the cleanup merged; returns its HEAD. */
async function moved(): Promise<{ root: string; head: string }> {
  const root = await storeRepository(roots);
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    git(root, "fetch", "--quiet", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
    git(root, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
  } finally {
    await storage.close();
  }
  return { root, head: git(root, "rev-parse", "HEAD").trim() };
}

async function withStore<T>(
  root: string,
  work: (storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>) => Promise<T>,
): Promise<T> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await work(storage);
  } finally {
    await storage.close();
  }
}

it("counts an owner rule the store holds, which made no commit, and its replacement", async () => {
  const { root, head } = await moved();
  // The migration imported the first rule; it was learned before and is not new here.
  const before = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(before).toMatchObject({ counts: { owner_rule: 0 }, entries: [] });

  await withStore(root, (storage) =>
    writeOwnerKnowledgeRule(storage, {
      statementId: "statement-korean",
      ruleId: newRuleId,
      text: newRuleText,
      supersedes: [ruleId],
    }),
  );
  expect(git(root, "rev-parse", "HEAD").trim()).toBe(head);

  const notice = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(notice).toMatchObject({ throughCommit: head, counts: { owner_rule: 1 } });
  expect(notice!.entries).toEqual([
    {
      kind: "owner_rule",
      path: `docs/instructions/generated/${newRuleId}.md`,
      title: "Answer in Korean",
      links: [],
      replaced: [`docs/instructions/generated/${ruleId}.md`],
    },
  ]);
  expect(notice!.storeThrough).toBeGreaterThan(0);
  const line = formatLearnedNotice(notice!)!;
  expect(line).toContain(`stored owner rule "Answer in Korean"`);
  expect(line).toContain(`replaced ${ruleId}`);
  expect(line).toContain("lervo knowledge rules");

  // Once shown, the same version is not reported again.
  const again = await projectLearnedNotice({
    root,
    shownThrough: head,
    storeShownThrough: notice!.storeThrough!,
    now: new Date(),
  });
  expect(again).toMatchObject({ counts: { owner_rule: 0 }, entries: [] });
  expect(again!.storeThrough).toBe(notice!.storeThrough);
});

it("reports a rule the store retired, once, as retired", async () => {
  const { root, head } = await moved();
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await withStore(root, (storage) =>
    changeKnowledgeRule(storage, {
      ruleId,
      request: {
        kind: "state",
        toState: "retired",
        reason: "owner_said",
        by: "owner",
        evidenceRefs: [],
      },
    }),
  );
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  expect(notice).toMatchObject({ counts: { owner_rule: 1 } });
  expect(notice!.entries).toEqual([
    {
      kind: "owner_rule",
      path: `docs/instructions/generated/${ruleId}.md`,
      title: null,
      links: [],
      retired: true,
    },
  ]);
  expect(formatLearnedNotice(notice!)).toContain(`retired owner rule ${ruleId}`);
});

it("says the store could not be read instead of reporting nothing learned", async () => {
  const { root, head } = await moved();
  // Another state directory holds no store for this project, so the store cannot be opened.
  const elsewhere = await mkdtemp(resolve(tmpdir(), "lervo-learned-store-missing-"));
  roots.push(elsewhere);
  process.env.LERVO_USER_STATE_DIRECTORY = elsewhere;
  const notice = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(notice).toMatchObject({ counts: { owner_rule: 0 }, storeUnread: "store_unreadable" });
  const line = formatLearnedNotice(notice!);
  expect(line).not.toBeNull();
  expect(line).toContain("could not read the knowledge store");
  expect(line).not.toContain("no action needed");
});

it("counts a rule once when both a Lervo commit and the store name it", async () => {
  const { root, head } = await moved();
  // A rule file Lervo committed before the store held the rules, then stated in the store.
  const path = `docs/instructions/generated/${newRuleId}.md`;
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), newRuleText);
  const lervo = {
    GIT_AUTHOR_NAME: "Lervo Knowledge",
    GIT_AUTHOR_EMAIL: "knowledge@lervo.invalid",
    GIT_COMMITTER_NAME: "Lervo Knowledge",
    GIT_COMMITTER_EMAIL: "knowledge@lervo.invalid",
  };
  execFileSync("git", ["-C", root, "add", "-A"], { env: { ...process.env, ...lervo } });
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "docs: apply an owner rule"], {
    env: { ...process.env, ...lervo },
  });
  await withStore(root, (storage) =>
    writeOwnerKnowledgeRule(storage, {
      statementId: "statement-korean",
      ruleId: newRuleId,
      text: newRuleText,
      supersedes: [],
    }),
  );
  const notice = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(notice).toMatchObject({ counts: { owner_rule: 1 } });
  expect(notice!.entries.map((entry) => entry.path)).toEqual([path]);
});

it("keeps the shown store version in the cursor", async () => {
  const { root, head } = await moved();
  await writeLearnedNoticeCursor(
    root,
    { throughCommit: head, storeThrough: 7 },
    new Date().toISOString(),
  );
  expect(await readLearnedNoticeCursor(root)).toMatchObject({
    shownThrough: head,
    storeShownThrough: 7,
  });
});
