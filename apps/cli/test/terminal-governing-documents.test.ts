import { readFile, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { KnowledgeDeliveryTrigger } from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import { governingDocumentsNotice } from "../src/terminal-governing-documents.js";
import { writeSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import { TERMINAL_HOOK_LIMITS } from "../src/terminal-hook-limits.js";
import { checkedKnowledgeAnswer } from "../src/terminal-knowledge-checked-answer.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { governingAnswerCharacters, knowledgeReading } from "../src/terminal-knowledge-reading.js";
import {
  emptiedKnowledgeSession,
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  MAXIMUM_GOVERNING_TOLD_PATHS,
  readTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import {
  afterFixtureCommit,
  pathRule,
  repository,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";
import { storeGoverningIndex } from "./governing-index-fixture.js";

const NOTICE =
  "What current documents say of a file this call reads or writes. Open them at the line before you edit the file; a condition or an exception may stand beside it:";

/** The fixture with an index in which one document names `apps/a.ts` and one only its directory. */
async function governed() {
  const root = await repository();
  await writeFile(resolve(root, "apps/b.ts"), "export {};\n");
  await storeGoverningIndex(root, {
    "docs/a.md": ["apps/a.ts"],
    "docs/apps.md": ["apps/", "docs/a.md"],
  });
  await sessionStart(root, "startup");
  return root;
}
const leftOut = (files: string) =>
  `governing_documents_left_out: ${files} of this call named by current documents did not fit in this answer. The next call on such a file names its documents; \`lervo knowledge query "<purpose and path>"\` names them now.`;
const context = (answer: Awaited<ReturnType<typeof tool>>) =>
  answer.hookSpecificOutput?.additionalContext ?? "";
const read = (root: string, path: string, extra = {}) =>
  tool(root, "Read", { file_path: resolve(root, path) }, extra);
const notice = (path: string) => `${NOTICE}\n- ${path}: docs/a.md`;

it("names a file's documents at its first read, once per context, a subagent's its own", async () => {
  const root = await governed();
  const first = context(await read(root, "apps/a.ts"));
  // The rules of the call come first.
  expect(first.indexOf("Split CLI modules")).toBeGreaterThanOrEqual(0);
  expect(first.endsWith(notice("apps/a.ts"))).toBe(true);
  expect(await read(root, "apps/a.ts")).toEqual({});
  const subagent = { agent_id: "sub-1", agent_type: "general-purpose" };
  expect(context(await read(root, "apps/a.ts", subagent))).toContain(notice("apps/a.ts"));
  expect(context(await read(root, "apps/a.ts", subagent))).not.toContain(NOTICE);
  await sessionStart(root, "compact");
  expect(context(await read(root, "apps/a.ts"))).toContain(notice("apps/a.ts"));
});

it("gives the line and the words of the document to open first, the line of the next, and a count", async () => {
  const [evidenceRoot, executionRoot] = [await repository(), await repository()];
  const names = ["apps/a.ts"];
  await storeGoverningIndex(evidenceRoot, {
    "docs/decisions/0001-old.md": names,
    "docs/decisions/0002-new.md": names,
    "docs/now.md": names,
  });
  // The words are those of the checkout the call works in; one it does not hold keeps its name.
  await writeFile(resolve(evidenceRoot, "docs/now.md"), "apps/a.ts of another branch\n");
  await writeFile(resolve(executionRoot, "docs/now.md"), "# Now\n\n`apps/a.ts` keeps one job.\n");
  const given = (characterLimit: number) =>
    governingDocumentsNotice({
      evidenceRoot,
      executionRoot,
      triggers: [{ kind: "read", paths: names }],
      session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      characterLimit,
      before: [],
    })?.text;
  const whole = `${NOTICE}\n- apps/a.ts: docs/now.md:3 says "\`apps/a.ts\` keeps one job."; docs/decisions/0002-new.md; and 1 more`;
  expect(given(whole.length + 2)).toBe(whole);
  // Without room for the words, the places still come.
  expect(given(whole.length + 1)).toBe(
    `${NOTICE}\n- apps/a.ts: docs/now.md:3; docs/decisions/0002-new.md; and 1 more`,
  );
});

it("gives every file its places before any file its words", async () => {
  const root = await repository();
  const paths = Array.from({ length: 9 }, (_, at) => `apps/${"long-".repeat(10)}${at}.ts`);
  await storeGoverningIndex(root, { "docs/a.md": paths });
  await writeFile(
    resolve(root, "docs/a.md"),
    paths.map((path) => `- ${path} ${"w".repeat(200)}`).join("\n"),
  );
  const { text, session } = governingDocumentsNotice({
    evidenceRoot: root,
    executionRoot: root,
    triggers: [{ kind: "write", paths }],
    session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
    characterLimit: 9_000,
    before: [],
  })!;
  expect(session.governingToldPaths).toEqual(paths);
  const lines = text!.split("\n").slice(1);
  expect(lines).toHaveLength(9);
  const worded = lines.filter((line) => line.includes(" says ")).length;
  expect(worded).toBeGreaterThan(0);
  expect(worded).toBeLessThan(9);
  expect(text!.length).toBeLessThanOrEqual(1_500);
});

it("names them at a shell read, and not for a directory, a document, or a file only a directory covers", async () => {
  const root = await governed();
  expect(context(await tool(root, "Bash", { command: "ls apps/ && cat docs/a.md" }))).not.toContain(
    NOTICE,
  );
  expect(context(await read(root, "apps/b.ts"))).not.toContain(NOTICE);
  expect(context(await tool(root, "Bash", { command: "sed -n 1,5p apps/a.ts" }))).toContain(
    notice("apps/a.ts"),
  );
});

it("names no documents for a command's words that are no file here, though a document names them", async () => {
  const root = await repository();
  // A document that writes the folders `pr/` and `view/` names those paths.
  await storeGoverningIndex(root, { "docs/a.md": ["pr", "view", "apps/a.ts", "apps/new.ts"] });
  const noticed = (trigger: KnowledgeDeliveryTrigger) =>
    governingDocumentsNotice({
      evidenceRoot: root,
      executionRoot: root,
      triggers: [trigger],
      session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      characterLimit: 9_000,
      before: [],
    });
  const paths = ["pr", "view", "apps/a.ts", "apps/new.ts"];
  for (const trigger of [
    { kind: "read", paths },
    { kind: "write", paths, possible: true },
  ] as const) {
    const given = noticed(trigger);
    expect(given?.text).toBe(notice("apps/a.ts"));
    expect(given?.session).toEqual({
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      governingToldPaths: ["apps/a.ts"],
    });
  }
  expect(noticed({ kind: "read", paths: ["pr", "view"] })).toBeNull();
  // A write may make the file a document already names.
  expect(noticed({ kind: "write", paths: ["apps/new.ts"] })?.text).toBe(notice("apps/new.ts"));
});

it("says nothing at a shell call whose words a document names as folders", async () => {
  const root = await repository();
  await storeGoverningIndex(root, { "docs/a.md": ["pr", "view", "apps/a.ts"] });
  // Else the second call is held for the fixture's files, as if the first had written them.
  await afterFixtureCommit();
  await sessionStart(root, "startup");
  expect(context(await tool(root, "Bash", { command: "gh pr view 12" }))).not.toContain(NOTICE);
  const both = await tool(root, "Bash", { command: "gh pr view 12 && cat apps/a.ts" });
  expect(context(both)).toContain(notice("apps/a.ts"));
});

const names = Array.from({ length: 24 }, (_, at) => `knowledge-part-${at}`).join(",");
it.each([
  ["a word too long for a name", `foo ${"QUJD".repeat(80)} && cat apps/a.ts`],
  ["a brace list read as one name", `cat apps/a.ts && wc -l apps/{a,${names}}.ts`],
  ["a link to itself", "cat apps/loop.ts apps/a.ts"],
])("gives the call's rules and documents beside %s", async (_, command) => {
  const root = await repository();
  await symlink("loop.ts", resolve(root, "apps/loop.ts"));
  await storeGoverningIndex(root, { "docs/a.md": ["apps/a.ts"] });
  await sessionStart(root, "startup");
  const given = context(await tool(root, "Bash", { command }));
  expect(given).toContain("Split CLI modules");
  expect(given).toContain(notice("apps/a.ts"));
});

it("looks for the file in the checkout the call works in, not where the index is", async () => {
  const [evidenceRoot, executionRoot] = [await repository(), await repository()];
  await storeGoverningIndex(evidenceRoot, { "docs/a.md": ["apps/only-here.ts"] });
  const noticed = () =>
    governingDocumentsNotice({
      evidenceRoot,
      executionRoot,
      triggers: [{ kind: "read", paths: ["apps/only-here.ts"] }],
      session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      characterLimit: 9_000,
      before: [],
    });
  expect(noticed()).toBeNull();
  await writeFile(resolve(executionRoot, "apps/only-here.ts"), "export {};\n");
  expect(noticed()?.text).toBe(notice("apps/only-here.ts"));
});

it("leaves a held write to its repeat, which carries the documents", async () => {
  const root = await governed();
  const edit = () =>
    tool(root, "Edit", {
      file_path: resolve(root, "apps/a.ts"),
      old_string: "export {};",
      new_string: "export const a = 1;",
    });
  const held = (await edit()).hookSpecificOutput;
  expect(held?.permissionDecision).toBe("deny");
  expect(held?.permissionDecisionReason).not.toContain(NOTICE);
  const repeated = await edit();
  expect(repeated.hookSpecificOutput?.permissionDecision).toBeUndefined();
  expect(context(repeated)).toContain(notice("apps/a.ts"));
});

it("remembers only the files that fit, bounded, and says nothing without an index", async () => {
  const root = await repository();
  // Longer than the line that counts it, so leaving it out saves room.
  const second = `apps/${"b".repeat(240)}.ts`;
  const triggers = [{ kind: "write" as const, paths: ["apps/a.ts", second] }];
  const input = {
    evidenceRoot: root,
    executionRoot: root,
    triggers,
    session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
    characterLimit: 9_000,
    before: [],
  };
  expect(governingDocumentsNotice(input)).toBeNull();
  await storeGoverningIndex(root, { "docs/a.md": ["apps/a.ts", second] });
  const one = governingDocumentsNotice({
    ...input,
    characterLimit: `${notice("apps/a.ts")}\n${leftOut("2 files")}`.length + 2,
  });
  expect(one).toMatchObject({
    text: `${notice("apps/a.ts")}\n${leftOut("1 file")}`,
    session: { governingToldPaths: ["apps/a.ts"], governingLeftOutCount: 1 },
  });
  const next = governingDocumentsNotice({ ...input, session: one!.session });
  expect(next?.text).toBe(notice(second));

  const full = Array.from({ length: MAXIMUM_GOVERNING_TOLD_PATHS }, (_, index) => `${index}.ts`);
  const bounded = governingDocumentsNotice({
    ...input,
    session: { ...input.session, governingToldPaths: full },
  });
  expect(bounded?.session.governingToldPaths).toEqual([...full.slice(2), "apps/a.ts", second]);
  expect(emptiedKnowledgeSession(bounded!.session, new Date(0)).governingToldPaths).toBeUndefined();
});

it("names them at a first read whose rules fill their own room", async () => {
  const root = await governed();
  const rule = resolve(root, `docs/instructions/generated/${pathRule}.md`);
  await writeFile(
    rule,
    `${await readFile(rule, "utf8")}\n${"Keep each module cohesive and small. ".repeat(32)}\n`,
  );
  const first = context(await read(root, "apps/a.ts"));
  expect(first).toContain("Keep each module cohesive");
  // The rules' own 1,500 characters would have no room left for the notice.
  expect(first.length).toBeGreaterThan(1_500);
  expect(first).toContain(notice("apps/a.ts"));
});

it("keeps to its own bound, and says and counts the files it left out", async () => {
  const root = await repository();
  const paths = Array.from({ length: 20 }, (_, at) => `apps/${"long-".repeat(20)}${at}.ts`);
  await storeGoverningIndex(root, { "docs/a.md": paths });
  const input = {
    evidenceRoot: root,
    executionRoot: root,
    triggers: [{ kind: "write" as const, paths }],
    session: { ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, governingLeftOutCount: 3 },
    characterLimit: 9_000,
    before: [],
  };
  const { text, session } = governingDocumentsNotice(input)!;
  const given = session.governingToldPaths!.length;
  expect(given).toBeGreaterThan(5);
  expect(text!.length).toBeLessThanOrEqual(1_500);
  expect(text!.endsWith(`\n${leftOut(`${20 - given} files`)}`)).toBe(true);
  expect(session.governingLeftOutCount).toBe(3 + 20 - given);
  // The count is the session's, so an emptied context keeps it.
  expect(emptiedKnowledgeSession(session, new Date(0)).governingLeftOutCount).toBe(23 - given);
  // Room for the count alone, then for nothing: still counted, and no file is marked told.
  const line = leftOut("20 files");
  const alone = governingDocumentsNotice({ ...input, characterLimit: line.length + 2 });
  expect(alone?.text).toBe(line);
  const none = governingDocumentsNotice({ ...input, characterLimit: line.length + 1 });
  expect(none).toMatchObject({ text: null, session: { governingLeftOutCount: 23 } });
  expect(none?.session.governingToldPaths).toBeUndefined();
});

const launchId = `lch_${"a".repeat(24)}`;
const gone = `rule_${"9".repeat(24)}`;
const deliver = (root: string, session: string, path: string, given: object = {}) =>
  deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: session,
    calls: [{ kind: "read", paths: [resolve(root, path)] }],
    characterLimit: 1_500,
    occasion: `${session}-${path}`,
    agentId: null,
    deadlineMs: Number.POSITIVE_INFINITY,
    now: new Date(),
    environment: {},
    ...given,
  });
const kept = (root: string, session: string) =>
  readTerminalKnowledgeSession(root, "claude", session);

it("takes only what the call's rules left of the answer", async () => {
  const root = await governed();
  const rules = (await deliver(root, "alone", "apps/b.ts")).text;
  expect(rules).not.toBe("");
  const whole = rules.length + 2 + notice("apps/a.ts").length;
  const fits = await deliver(root, "fits", "apps/a.ts", { governingCharacterLimit: whole });
  expect(fits.text).toBe(`${rules}\n\n${notice("apps/a.ts")}`);
  const short = await deliver(root, "short", "apps/a.ts", { governingCharacterLimit: whole - 1 });
  expect(short.text).toBe(rules);
  expect(await kept(root, "short")).toMatchObject({ governingLeftOutCount: 1 });
});

it("takes only what the answer's other notices left", async () => {
  const root = await governed();
  const environment = { LERVO_LAUNCH_ID: launchId };
  const ended = `No longer applies: ${gone}`;
  const whole = ended.length + 2 + notice("apps/a.ts").length;
  for (const [session, governingCharacterLimit, named] of [
    ["fits", whole, true],
    ["short", whole - 1, false],
  ] as const) {
    await writeSessionPromptEvidence({
      evidenceRoot: root,
      provider: "claude",
      providerSessionId: session,
      launchId,
      rules: [{ ruleId: gone, contentHash: "sha256:gone" }],
      instructionsDigest: "sha256:none",
      now: new Date(),
    });
    await deliver(root, session, "apps/b.ts", { environment });
    const { text } = await deliver(root, session, "apps/a.ts", {
      environment,
      governingCharacterLimit,
    });
    expect(text.startsWith(ended)).toBe(true);
    expect(text.includes(notice("apps/a.ts"))).toBe(named);
  }
});

it("neither gives nor remembers them past the hook's deadline", async () => {
  const root = await governed();
  const late = await deliver(root, "late", "apps/a.ts", { answering: () => false });
  expect(late.text).not.toContain(NOTICE);
  expect((await kept(root, "late")).governingToldPaths).toBeUndefined();
  expect((await deliver(root, "late", "apps/a.ts")).text).toContain(notice("apps/a.ts"));
});

it("leaves the provider's answer room for the rules that end it and the lines the hook adds", async () => {
  const root = await governed();
  const reading = knowledgeReading("claude")!;
  const answered = async (providerSessionId: string, endingCharacters: number) => {
    const file = { file_path: resolve(root, "apps/a.ts") };
    const { answer } = await checkedKnowledgeAnswer({
      input: {
        event: "PreToolUse",
        providerSessionId,
        toolName: "Read",
        toolInput: file,
        toolUseId: providerSessionId,
        workingDirectory: root,
      },
      provider: "claude",
      workingDirectory: root,
      environment: {},
      keeping: { at: new Date(), limits: TERMINAL_HOOK_LIMITS, tell: undefined },
      reading,
      ending: Promise.resolve({
        text: "e".repeat(endingCharacters),
        version: 1,
        ruleForms: [],
        fullRules: [],
      }),
      recordedEnding: Promise.resolve(null),
      asksPromises: false,
      call: {
        calls: [{ kind: "read", paths: [file.file_path] }],
        classified: true,
        namedPaths: [file.file_path],
        home: root,
      },
    });
    return answer!.text;
  };
  const whole = await answered("short-ending", 1);
  expect(whole.endsWith(notice("apps/a.ts"))).toBe(true);
  // The hook's own lines after the knowledge, such as work changes, keep their room.
  const longest = governingAnswerCharacters(reading.contextCharacterLimit) - whole.length;
  expect(await answered("longest-ending", longest)).toBe(whole);
  expect(await answered("longer-ending", longest + 1)).not.toContain(NOTICE);
});
