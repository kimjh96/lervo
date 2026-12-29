// The learned notice under store authority (ADR-0687): an owner rule written to the knowledge
// store makes no Git commit, so the notice reads the store's rule events beside the commits.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { canonicalJson, knowledgeRuleProfileItemId, sha256 } from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  changeKnowledgeRule,
  runKnowledgeRuleScopeCycle,
  exportKnowledgeStore,
  importKnowledgeStore,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  readKnowledgeContent,
  readKnowledgeRule,
  restoreKnowledgeRule,
  writeKnowledge,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { formatLearnedNotice } from "../src/learned-notice-format.js";
import { projectLearnedNotice } from "../src/learned-notice-projection.js";
import {
  readLearnedNoticeCursor,
  unshownLearnedNotice,
  writeLearnedNoticeCursor,
} from "../src/learned-notice-state.js";
import { newRuleEvents } from "../src/learned-notice-store.js";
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

it("shows each held rule the statement kept, with the reason its version recorded (ADR-0782)", async () => {
  const { root, head } = await moved();
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await withStore(root, (storage) =>
    writeOwnerKnowledgeRule(storage, {
      statementId: "statement-korean",
      ruleId: newRuleId,
      text: newRuleText,
      supersedes: [],
      held: { ruleIds: [ruleId], checkedKept: [{ ruleId, reason: "scope_not_shared" }] },
    }),
  );
  const since = first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough };
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...since,
    now: new Date(),
  });
  expect(notice!.entries).toEqual([
    {
      kind: "owner_rule",
      path: `docs/instructions/generated/${newRuleId}.md`,
      title: "Answer in Korean",
      links: [],
      kept: [ruleId],
      keptReasons: { [ruleId]: "scope_not_shared" },
    },
  ]);
  expect(formatLearnedNotice(notice!)).toContain(
    `(kept ${ruleId} (scope_not_shared), not named as replaced; retire one with lervo knowledge instruction retire <rule-id>)`,
  );

  // A restore states nothing: the earlier statement's list is not shown again as kept now.
  await withStore(root, async (storage) => {
    await changeKnowledgeRule(storage, {
      ruleId: newRuleId,
      request: {
        kind: "state",
        toState: "retired",
        reason: "owner_said",
        by: "owner",
        evidenceRefs: [],
      },
    });
  });
  const retired = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...since,
    now: new Date(),
  });
  await withStore(root, (storage) =>
    restoreKnowledgeRule(storage, { ruleId: newRuleId, restorer: { by: "owner" } }),
  );
  const restored = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(retired!.storeThrough === undefined ? {} : { storeShownThrough: retired!.storeThrough }),
    now: new Date(),
  });
  expect(restored!.entries).toEqual([
    expect.objectContaining({ path: `docs/instructions/generated/${newRuleId}.md` }),
  ]);
  expect(restored!.entries[0]).not.toHaveProperty("kept");
  // A restore states no new text, so there was none to read: that is not a text left unread.
  expect(restored!.entries[0]!.title).toBeNull();
  expect(restored!.entries[0]).not.toHaveProperty("textUnread");
});

it("keeps only the first 80 characters of a long rule title", async () => {
  const { root, head } = await moved();
  const longTitle = "Answer in Korean ".repeat(8).trim();
  await withStore(root, (storage) =>
    writeOwnerKnowledgeRule(storage, {
      statementId: "statement-long-title",
      ruleId: newRuleId,
      text: newRuleText.replace("# Answer in Korean", `# ${longTitle}`),
      supersedes: [],
    }),
  );
  const notice = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(notice!.entries.map((entry) => entry.title)).toEqual([longTitle.slice(0, 80)]);
});

/** One scope cycle whose provider narrows the standing rule to apps/chat. */
async function deriveScope(root: string): Promise<void> {
  const storage = await openProjectStorage(root);
  try {
    await runKnowledgeRuleScopeCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now: () => new Date(),
      },
      {
        readRepository: async () => ({
          map: { areas: [], documents: [] },
          trackedPaths: ["apps/chat/src/reply.ts", "apps/cli/src/bin.ts"],
          head: "0".repeat(40),
          findTexts: async () => [],
        }),
        ask:
          () =>
          async ({ stage }) =>
            stage === "check"
              ? {
                  status: "answered",
                  value: { schemaVersion: 1, verdict: "agree", reasonIds: [], missedPaths: [] },
                }
              : {
                  status: "answered",
                  value: {
                    schemaVersion: 1,
                    reach: "narrower",
                    paths: [{ glob: "apps/chat/**", quote: "Reply in two sentences." }],
                    actions: [],
                    documents: [],
                    language: null,
                    confidence: "high",
                    probes: [],
                  },
                },
      },
    );
  } finally {
    await storage.close();
  }
}

/** The new rule stated, the last line of the standing rule replaced by it. */
async function replaceInPart(root: string): Promise<void> {
  await withStore(root, async (storage) => {
    const older = (await readKnowledgeRule(storage, root, ruleId))!;
    await writeOwnerKnowledgeRule(storage, {
      statementId: "statement-korean",
      ruleId: newRuleId,
      text: newRuleText,
      supersedes: [],
      checkedReplacedParts: [
        {
          ruleId,
          olderContentHash: sha256(older.text),
          sentences: [older.text.trim().split("\n").at(-1)!],
          checkRef: sha256("a check"),
        },
      ],
    });
  });
}

const profileHash = (root: string, ofRule: string) =>
  withStore(root, async (storage) => {
    const { items } = readKnowledgeStore(storage);
    return items.get(knowledgeRuleProfileItemId(ofRule))!.contentHash;
  });

/** Removes the stored content, so it cannot be read. */
async function loseContent(contentHash: string): Promise<void> {
  const state = process.env.LERVO_USER_STATE_DIRECTORY!;
  const files = (await readdir(state, { recursive: true })).filter((path) =>
    path.replaceAll("/", "").endsWith(contentHash.slice("sha256:".length)),
  );
  expect(files).toHaveLength(1);
  await rm(join(state, files[0]!));
}

/** Removes the stored content of the rule's profile. */
async function loseProfile(root: string, lostRuleId: string): Promise<void> {
  await loseContent(await profileHash(root, lostRuleId));
}

it("names a rule replaced in part whose own profile it cannot read", async () => {
  const { root, head } = await moved();
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await replaceInPart(root);
  await loseProfile(root, ruleId);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  expect(notice!.entries[0]).toMatchObject({
    partlyReplaced: [`docs/instructions/generated/${ruleId}.md`],
  });
});

it("names a rule the statement replaced only in part", async () => {
  const { root, head } = await moved();
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await replaceInPart(root);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  expect(notice!.entries).toEqual([
    {
      kind: "owner_rule",
      path: `docs/instructions/generated/${newRuleId}.md`,
      title: "Answer in Korean",
      links: [],
      partlyReplaced: [`docs/instructions/generated/${ruleId}.md`],
    },
  ]);
  expect(formatLearnedNotice(notice!)).toContain(`(replaced part of ${ruleId}, still in force)`);

  // Stated again, the rule still lists what it replaced; this version replaced nothing.
  await withStore(root, async (storage) => {
    await writeOwnerKnowledgeRule(storage, {
      statementId: "statement-korean-again",
      ruleId: newRuleId,
      text: `${newRuleText}\nStated again.\n`,
      supersedes: [],
    });
  });
  const again = await projectLearnedNotice({
    root,
    shownThrough: head,
    storeShownThrough: notice!.storeThrough!,
    now: new Date(),
  });
  expect(again!.entries).toHaveLength(1);
  expect(again!.entries[0]).not.toHaveProperty("partlyReplaced");

  // It still lists the rule when it ends it whole, which is then no rule still in force.
  await withStore(root, async (storage) => {
    await writeOwnerKnowledgeRule(storage, {
      statementId: "statement-korean-whole",
      ruleId: newRuleId,
      text: newRuleText,
      supersedes: [ruleId],
    });
  });
  const whole = await projectLearnedNotice({
    root,
    shownThrough: head,
    storeShownThrough: again!.storeThrough!,
    now: new Date(),
  });
  const entry = whole!.entries.find((each) => each.path?.includes(newRuleId));
  expect(entry).toBeDefined();
  expect(entry).not.toHaveProperty("partlyReplaced");
});

it("names a rule with sentences that hold again since the rule was stated", async () => {
  const { root, head } = await moved();
  await replaceInPart(root);
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  const latestRuleId = `rule_${"9".repeat(24)}`;
  await withStore(root, async (storage) => {
    await writeOwnerKnowledgeRule(storage, {
      statementId: "statement-latest",
      ruleId: latestRuleId,
      text: "# Answer in both\n\nAnswer in both languages.\n",
      supersedes: [newRuleId],
      held: { ruleIds: [ruleId], checkedKept: [{ ruleId, reason: "check_deferred" }] },
    });
  });
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    storeShownThrough: first!.storeThrough!,
    now: new Date(),
  });
  const entry = notice!.entries.find((learned) => learned.path.includes(latestRuleId));
  expect(entry).toMatchObject({ returned: [ruleId] });
  expect(formatLearnedNotice(notice!)).toContain(
    `(replaced ${newRuleId}) (sentences of ${ruleId} hold again)`,
  );
});

it("says when it cannot read the text of a stored rule, rather than that it has no title", async () => {
  const { root, head } = await moved();
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await replaceInPart(root);
  await loseContent(sha256(newRuleText));
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  expect(notice!.entries[0]).toMatchObject({
    path: `docs/instructions/generated/${newRuleId}.md`,
    title: null,
    textUnread: true,
  });
  expect(formatLearnedNotice(notice!)).toContain("rule_text_unread: Lervo could not read its text");
});

it("says when it cannot read what a stored rule kept or replaced in part", async () => {
  const { root, head } = await moved();
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await replaceInPart(root);
  await loseProfile(root, newRuleId);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  expect(notice!.entries[0]).toEqual({
    kind: "owner_rule",
    path: `docs/instructions/generated/${newRuleId}.md`,
    title: "Answer in Korean",
    links: [],
    profileUnread: true,
  });
  expect(formatLearnedNotice(notice!)).toContain("rule_profile_unread: Lervo could not read");
});

it("says the store could not be read instead of reporting nothing learned", async () => {
  const { root, head } = await moved();
  // Another state directory holds no store for this project, so the store cannot be opened.
  const elsewhere = await mkdtemp(resolve(tmpdir(), "lervo-learned-store-missing-"));
  roots.push(elsewhere);
  process.env.LERVO_USER_STATE_DIRECTORY = elsewhere;
  const notice = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(notice).toMatchObject({
    counts: { owner_rule: 0 },
    storeUnread: { reason: "store_unreadable", since: expect.any(String) },
  });
  const line = formatLearnedNotice(notice!);
  expect(line).not.toBeNull();
  expect(line).toContain("could not read the knowledge store");
  expect(line).not.toContain("no action needed");

  // Told once: the same failure, prepared again, keeps its start and is not shown again.
  const shown = unshownLearnedNotice(notice!, null)!;
  expect(shown.storeUnreadSince).toBe(notice!.storeUnread!.since);
  const cursor = {
    schemaVersion: 1 as const,
    shownThrough: head,
    shownAt: new Date().toISOString(),
    storeUnreadShownSince: shown.storeUnreadSince!,
  };
  const later = await projectLearnedNotice({
    root,
    shownThrough: head,
    previousStoreUnread: notice!.storeUnread!,
    now: new Date(Date.now() + 60_000),
  });
  expect(later!.storeUnread).toEqual(notice!.storeUnread);
  expect(unshownLearnedNotice(later!, cursor)).toBeNull();

  // Once the store reads again and then fails anew, the new failure is told.
  const anew = await projectLearnedNotice({
    root,
    shownThrough: head,
    now: new Date(Date.now() + 120_000),
  });
  expect(anew!.storeUnread!.since).not.toBe(notice!.storeUnread!.since);
  expect(unshownLearnedNotice(anew!, cursor)).not.toBeNull();
});

it("does not report rules a store bundle import brings to another host", async () => {
  const { root, head } = await moved();
  await withStore(root, (storage) =>
    writeOwnerKnowledgeRule(storage, {
      statementId: "statement-korean",
      ruleId: newRuleId,
      text: newRuleText,
      supersedes: [],
    }),
  );
  const bundle = await withStore(root, (storage) => exportKnowledgeStore(storage));
  // A host without the store imports it: both rules arrive, and neither is new owner text here.
  const host = await mkdtemp(resolve(tmpdir(), "lervo-learned-store-host-"));
  roots.push(host);
  process.env.LERVO_USER_STATE_DIRECTORY = host;
  await withStore(root, (storage) => importKnowledgeStore(storage, bundle.bytes));
  const notice = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(notice).toMatchObject({ counts: { owner_rule: 0 }, entries: [] });
  expect(notice!.storeUnread).toBeUndefined();
});

it("does not report rule text an import publishes without the rule's profile", async () => {
  const { root, head } = await moved();
  // What a migration import publishes for a rule whose profile the store already keeps, or one
  // with no title: the text alone, with no statement event.
  const bytes = new TextEncoder().encode(newRuleText);
  const contentHash = sha256(bytes);
  await withStore(root, async (storage) =>
    writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"a".repeat(24)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: [{ itemId: newRuleId, kind: "owner_rule", contentHash }],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
    }),
  );
  const notice = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  expect(notice).toMatchObject({ counts: { owner_rule: 0 }, entries: [] });
});

it("reads past an event a repair recorded late for an older version", () => {
  const at = new Date().toISOString();
  const published = (seq: number, version: number) => ({
    seq,
    type: "knowledge.version.published",
    occurredAt: at,
    payload: { version, itemChanges: [] },
  });
  // Newest first: a late `state_changed` for version 2 sits above versions 4 and 3.
  const history = [
    { seq: 9, type: "knowledge.rule.state_changed", occurredAt: at, payload: { version: 2 } },
    published(8, 4),
    published(7, 3),
    published(6, 2),
  ];
  const list = (options: { beforeSeq?: number; limit?: number }) =>
    history.filter((event) => options.beforeSeq === undefined || event.seq < options.beforeSeq);
  const events = newRuleEvents(list as never, 2, new Date());
  expect(events.map((event) => event.version)).toEqual([4, 3]);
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

it("does not tell an earlier scope again when part of the rule was replaced since", async () => {
  const { root, head } = await moved();
  await deriveScope(root);
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await replaceInPart(root);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  expect(notice!.entries.map((entry) => entry.path)).toEqual([
    `docs/instructions/generated/${newRuleId}.md`,
  ]);
});

it("tells the owner where Lervo scoped a rule, with its undo", async () => {
  const { root, head } = await moved();
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await deriveScope(root);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  expect(notice!.entries).toEqual([
    {
      kind: "owner_rule",
      path: `docs/instructions/generated/${ruleId}.md`,
      title: null,
      links: [],
      scope: { outcome: "derived", paths: ["apps/chat/**"], actions: [], reasonIds: [] },
    },
  ]);
  const line = formatLearnedNotice(notice!)!;
  expect(line).toContain(
    `scoped owner rule ${ruleId} to apps/chat/** (undo: lervo knowledge rules restore ${ruleId} --scope)`,
  );
  expect(line).not.toContain("instruction retire");
});

const standingRuleId = `rule_${"e".repeat(24)}`;
const profileId = knowledgeRuleProfileItemId(ruleId);

/** What the owner is told of the changes `review` made after everything before it was shown. */
async function toldOfReview(
  review: (root: string) => Promise<unknown>,
): Promise<{ entries: unknown[]; line: string | null }> {
  const { root, head } = await moved();
  await withStore(root, (storage) =>
    writeOwnerKnowledgeRule(storage, {
      statementId: "statement-standing",
      ruleId: standingRuleId,
      text: newRuleText.replaceAll(newRuleId, standingRuleId),
      supersedes: [],
    }),
  );
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  await review(root);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
    now: new Date(),
  });
  return {
    entries: notice?.entries ?? [],
    line: notice === null ? null : formatLearnedNotice(notice),
  };
}

type KnowledgeVersionEvent = ReturnType<
  NonNullable<Parameters<typeof writeKnowledge>[1]["withVersion"]>
>[number];

/** Publishes the profiles with the changes as one version, as the review of standing rules does. */
async function publishProfiles(
  root: string,
  changes: Record<string, object>,
  events?: (projectId: string, version: number) => KnowledgeVersionEvent[],
): Promise<void> {
  await withStore(root, async (storage) => {
    const store = readKnowledgeStore(storage);
    const profiles = await Promise.all(
      Object.entries(changes).map(async ([itemId, change]) => {
        const { contentHash: before } = store.items.get(itemId)!;
        const stored = (await readKnowledgeContent(storage, before)).toString();
        const bytes = Buffer.from(canonicalJson({ ...(JSON.parse(stored) as object), ...change }));
        return { itemId, bytes, contentHash: sha256(bytes) };
      }),
    );
    const written = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${profiles[0]!.contentHash.slice(-24)}`,
        origin: "lervo",
        baseVersion: store.version,
        afterRequestIds: [],
        changes: profiles.map(({ itemId, contentHash }) => ({
          itemId,
          kind: "rule_profile",
          contentHash,
        })),
      },
      contents: new Map(profiles.map(({ contentHash, bytes }) => [contentHash, bytes])),
      writer: "local",
      ...(events === undefined
        ? {}
        : { withVersion: (version) => events(storage.manifest.projectId, version) }),
    });
    expect(written).toMatchObject({ outcome: "publish" });
  });
}

const publishProfile = (root: string, change: object) =>
  publishProfiles(root, { [profileId]: change });

const reviewed = (review: object) => ({
  kind: "owner_rule",
  path: `docs/instructions/generated/${ruleId}.md`,
  title: null,
  links: [],
  review,
});
const undo = `(undo: lervo knowledge rules restore ${ruleId})`;
const endedParts = [
  { sentences: ["Reply in two sentences."], endsWhen: "a day", checkRef: sha256("a check") },
];
const replacedParts = [
  { by: standingRuleId, sentences: ["Reply in two sentences."], checkRef: sha256("a check") },
];

it("tells the owner that the review ended a rule whose task is over, with its undo", async () => {
  const { entries, line } = await toldOfReview((root) =>
    withStore(root, (storage) =>
      changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "state",
          toState: "retired",
          reason: "ended",
          by: "lervo",
          evidenceRefs: [sha256("a check")],
        },
      }),
    ),
  );
  expect(entries).toEqual([{ ...reviewed({ outcome: "ended" }), retired: true }]);
  expect(line).toContain(`ended owner rule ${ruleId}, since what it asks for is over ${undo}`);
});

it("tells the owner that the review found a later rule in the place of one", async () => {
  const { entries, line } = await toldOfReview((root) =>
    withStore(root, (storage) =>
      changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "state",
          toState: "superseded",
          reason: "newer_statement",
          by: "lervo",
          supersededBy: standingRuleId,
          evidenceRefs: [sha256("a check")],
        },
      }),
    ),
  );
  expect(entries).toEqual([reviewed({ outcome: "replaced", by: standingRuleId })]);
  expect(line).toContain(`replaced owner rule ${ruleId} with ${standingRuleId} ${undo}`);
});

const changeUnread = {
  kind: "owner_rule",
  path: `docs/instructions/generated/${ruleId}.md`,
  title: null,
  links: [],
  changeUnread: true,
};

describe("the older sentences that hold again when the review replaced a rule", () => {
  const thirdRuleId = `rule_${"7".repeat(24)}`;
  /** The later rule's place and the sentences that hold again, in one version as the review writes. */
  const replaced = (root: string, returnedBy: string, holdAgain = [thirdRuleId]) =>
    publishProfiles(
      root,
      {
        [profileId]: { state: "superseded", supersededBy: standingRuleId },
        [knowledgeRuleProfileItemId(standingRuleId)]: {
          returnedParts: holdAgain.map((older) => ({
            ruleId: older,
            by: returnedBy,
            sentences: ["Reply in two sentences."],
          })),
        },
      },
      (projectId, version) => [
        {
          type: "knowledge.rule.state_changed",
          payload: {
            projectId,
            ruleId,
            version,
            fromState: "active",
            toState: "superseded",
            reason: "newer_statement",
            by: "lervo",
            supersededBy: standingRuleId,
            evidenceRefs: [sha256("a check")],
          },
        },
      ],
    );

  it("are named by their rule", async () => {
    const { entries, line } = await toldOfReview((root) => replaced(root, ruleId));
    expect(entries).toEqual([
      { ...reviewed({ outcome: "replaced", by: standingRuleId }), returned: [thirdRuleId] },
    ]);
    expect(line).toContain(`with ${standingRuleId} (sentences of ${thirdRuleId} hold again)`);
  });

  it("name each of their rules once, in order", async () => {
    const fourthRuleId = `rule_${"8".repeat(24)}`;
    const { entries } = await toldOfReview((root) =>
      replaced(root, ruleId, [fourthRuleId, thirdRuleId, fourthRuleId]),
    );
    expect(entries).toEqual([
      {
        ...reviewed({ outcome: "replaced", by: standingRuleId }),
        returned: [thirdRuleId, fourthRuleId],
      },
    ]);
  });

  it("are not told for a rule that this change did not replace", async () => {
    const { entries } = await toldOfReview((root) => replaced(root, newRuleId));
    expect(entries).toEqual([reviewed({ outcome: "replaced", by: standingRuleId })]);
  });

  it("are unknown while the later rule's record cannot be read", async () => {
    const { entries, line } = await toldOfReview(async (root) => {
      await replaced(root, ruleId);
      await loseProfile(root, standingRuleId);
    });
    expect(entries).toEqual([
      { ...reviewed({ outcome: "replaced", by: standingRuleId }), profileUnread: true },
      { ...changeUnread, path: `docs/instructions/generated/${standingRuleId}.md` },
    ]);
    expect(line).toContain("rule_profile_unread: Lervo could not read which older sentences");
  });
});

it.each([
  ["ended", { endedParts }, { outcome: "part_ended" }, `ended part of owner rule ${ruleId}, `],
  [
    "replaced",
    { replacedParts },
    { outcome: "part_replaced", by: standingRuleId },
    `replaced part of owner rule ${ruleId} with ${standingRuleId}, `,
  ],
])("tells the owner which part of a rule the review %s", async (_, parts, review, words) => {
  const { entries, line } = await toldOfReview((root) => publishProfile(root, parts));
  expect(entries).toEqual([reviewed(review)]);
  expect(line).toContain(`${words}the rest still in force ${undo}`);
});

it("says that a rule's record changed when it cannot read what changed", async () => {
  const { entries, line } = await toldOfReview(async (root) => {
    await publishProfile(root, { endedParts });
    await loseProfile(root, ruleId);
  });
  expect(entries).toEqual([changeUnread]);
  expect(line).toContain(`${ruleId} (rule_profile_unread: Lervo could not read what changed`);
  expect(line).not.toContain("undo");
});

it("calls no part new when it cannot read what the rule's record said before", async () => {
  const { root, head } = await moved();
  await publishProfile(root, { endedParts });
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  const before = await profileHash(root, ruleId);
  await publishProfile(root, { endedParts, unenforceableReason: null });
  await loseContent(before);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: head,
    storeShownThrough: first!.storeThrough!,
    now: new Date(),
  });
  expect(notice!.entries).toEqual([changeUnread]);
});

it("tells nothing of a profile that only lost a part, or changed beside its parts", async () => {
  const { root, head } = await moved();
  await deriveScope(root);
  await publishProfile(root, { endedParts });
  const first = await projectLearnedNotice({ root, shownThrough: head, now: new Date() });
  const after = async () =>
    projectLearnedNotice({
      root,
      shownThrough: head,
      ...(first!.storeThrough === undefined ? {} : { storeShownThrough: first!.storeThrough }),
      now: new Date(),
    });
  await publishProfile(root, { endedParts, unenforceableReason: null });
  expect((await after())?.entries ?? []).toEqual([]);
  await publishProfile(root, { endedParts: undefined });
  expect((await after())?.entries ?? []).toEqual([]);
});
