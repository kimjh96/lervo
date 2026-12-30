import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  readEffectNotices,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  agentMemoryRemarked,
  assignWork,
  dropWork,
  type AgentMemoryEntry,
  type AgentMemoryGroundMaterial,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { judgeMemoryGround } from "../src/agent-memory-ground.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { AGENT_MEMORY_GROUND_PURPOSE } from "../src/foreground-share.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { moveWork } from "../src/work-record-store.js";

vi.mock("../src/instruction-capture-assessment.js", async (original) => ({
  ...(await original<typeof import("../src/instruction-capture-assessment.js")>()),
  runGovernedCaptureCall: vi.fn(),
}));
const governed = vi.mocked(runGovernedCaptureCall);
const execute = promisify(execFile);

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
beforeEach(() => void governed.mockReset());
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const agent: WorkAgent = { kind: "agent", agentId, workspaceId: `wsp_${"b".repeat(24)}` };
const named = `pli_${"c".repeat(24)}`;
const START = "2026-12-01T00:00:00.000Z";
const WRITTEN = "2026-12-02T00:00:00.000Z";
const LATER = "2026-12-03T00:00:00.000Z";
const WEEK_AFTER_LATER = "2026-12-10T00:00:00.000Z";
const TWO_WEEKS_AFTER_LATER = "2026-12-17T00:00:00.000Z";
const CACHE = "export function dropOldest() {\n  return entries.shift();\n}\n\n\n\n// notes\n";
const QUOTE = "return entries.pop(); // the newest";

/** A repository whose `src/cache.ts` landed before any entry was written. */
async function project() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-ground-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_ground1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 24,
  });
  opened.push(events);
  const storage: ProjectStorage = {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 24,
    close: async () => {},
  };
  const git = (at: string, ...args: string[]) =>
    execute("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
      env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
    });
  const land = async (at: string, path: string, text: string, message = "change it") => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
    await git(at, "add", path);
    await git(at, "commit", "-q", "--no-verify", "-m", message);
  };
  const remove = async (at: string, path: string) => {
    await git(at, "rm", "-q", path);
    await git(at, "commit", "-q", "--no-verify", "-m", "remove it");
  };
  await git(START, "init", "-q", "-b", "main");
  await land(START, "src/cache.ts", CACHE, "start");
  /** Every entry's text reached a session, as the deliveries were folded before. */
  const reach = async (...itemIds: string[]) => {
    const path = resolve(root, ".lervo/state/knowledge/agent-memory/reached.json");
    await mkdir(dirname(path), { recursive: true });
    const at = Object.fromEntries(itemIds.map((id, index) => [id, `2026-12-02T0${index}:00:00Z`]));
    await writeFile(path, JSON.stringify({ schemaVersion: 1, afterSeq: 0, at }));
  };
  return { root, storage, land, remove, reach };
}
type Project = Awaited<ReturnType<typeof project>>;

const lesson = (change: Partial<AgentMemoryEntry> = {}): AgentMemoryEntry => ({
  schemaVersion: 1,
  agentId,
  workspaceId: null,
  subject: "cache/order",
  kind: "decision",
  text: "dropOldest() drops the oldest entry first.",
  scope: { paths: ["src/cache.ts"], actions: [] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: WRITTEN,
  ...change,
});

async function write(storage: ProjectStorage, change: Partial<AgentMemoryEntry> = {}) {
  const written = await recordAgentMemory(storage, {
    entry: lesson(change),
    checkEvidence: async () => ({ verdict: "verified" }),
  });
  return written.itemId;
}

const live = async (storage: ProjectStorage, itemId: string) =>
  (await readAgentMemory(storage, null)).entries.find((item) => item.itemId === itemId)!.entry;

interface Judged {
  asking: string;
  marks: string[];
  material: AgentMemoryGroundMaterial;
}
const judged: Judged[] = [];

const says = (verdict: string, shownIn = "", quote = "") => ({
  schemaVersion: 1,
  usefulPart: "",
  outdatedPart: "",
  why: "",
  shownIn,
  quote,
  verdict,
});
const CHANGED = says("changed", "src/cache.ts", QUOTE);
const TWO_PARTS =
  "dropOldest() drops the oldest entry first. Copy the entries before a loop drops them.";
const partly = (outdatedPart: string, quote = QUOTE) => ({
  ...says("partly", "src/cache.ts", quote),
  usefulPart: "Copy the entries before a loop drops them.",
  outdatedPart,
});

/** Keeps the entry, and finds the marks of these numbers wrong now. */
const keepsWith = (...soNow: number[]) => ({ ...says("keep"), soNow });

/** Answers each call with the next of `answers`; a string defers it for that reason. */
function answers(...given: (object | string | (() => Promise<object>))[]) {
  judged.length = 0;
  governed.mockReset();
  governed.mockImplementation(async (input) => {
    const next = given.shift();
    if (next === undefined) throw new Error("asked once too often");
    if (typeof next === "string") return { status: "deferred", reason: next } as never;
    const request = (await input.request()) as unknown as {
      untrustedLesson: AgentMemoryGroundMaterial["lesson"];
      untrustedWork: AgentMemoryGroundMaterial["work"];
      untrustedFiles: AgentMemoryGroundMaterial["files"];
      untrustedMarks?: { words: string }[];
    };
    judged.push({
      asking: input.call.captureId,
      marks: request.untrustedMarks?.map(({ words }) => words) ?? [],
      material: {
        lesson: request.untrustedLesson,
        work: request.untrustedWork,
        files: request.untrustedFiles,
      },
    });
    const value = typeof next === "function" ? await next() : next;
    if ("failed" in value) return { status: "failed" };
    // As the governed call answers when the resident's stop ends the provider.
    if ("cut" in value)
      return { status: "deferred", reason: "knowledge_cancelled", attempted: true };
    return { status: "assessed", provider: "claude", value, usage: null };
  });
}

function pass(storage: ProjectStorage, at = LATER, signal = new AbortController().signal) {
  return judgeMemoryGround(
    {
      storage,
      provider: "claude",
      signal,
      liveWorkPending: async () => false,
      now: () => new Date(at),
    },
    storage,
    async () => undefined,
  );
}

/** The line the lesson is about says something else from here on. */
const turnAround = ({ land }: Project, at = "2026-12-02T12:00:00Z") =>
  land(at, "src/cache.ts", `export function dropOldest() {\n  ${QUOTE}\n}\n`, "drop the newest");

describe("a lesson on a folder that names its exact files (ADR-1074)", () => {
  const FOLDER = { paths: ["src/"], actions: [] };
  const asked = (index = 0) => judged[index]!.material.files;

  it("asks again when a line of one of its files moved, and stays silent for one on the folder", async () => {
    const it = await project();
    const exact = await write(it.storage, { scope: { ...FOLDER, files: ["src/cache.ts"] } });
    const folder = await write(it.storage, { subject: "cache/folder", scope: FOLDER });
    await it.reach(exact, folder);
    answers();
    expect(await pass(it.storage, WRITTEN)).toMatchObject({ calls: 0, due: 0 });
    await turnAround(it);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1 });
    expect(asked()).toMatchObject([{ path: "src/cache.ts", exists: true }]);
    expect(asked()[0]!.linesSince).toContain(`+   ${QUOTE}`);
  });

  it("asks for a line that moved before its files were filled in", async () => {
    const it = await project();
    const itemId = await write(it.storage, { scope: FOLDER });
    await it.reach(itemId);
    await turnAround(it);
    answers();
    expect(await pass(it.storage)).toMatchObject({ calls: 0, due: 0 });
    await write(it.storage, { scope: { ...FOLDER, files: ["src/cache.ts"] } });
    await it.reach(itemId);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1 });
  });

  it("shows the file whose line moved first, however many files come before it", async () => {
    const it = await project();
    const others = Array.from({ length: 8 }, (_, index) => `src/a${index}.ts`);
    for (const path of others) await it.land(START, path, "dropOldest();\n");
    const itemId = await write(it.storage, {
      scope: { ...FOLDER, files: [...others, "src/cache.ts"] },
    });
    await it.reach(itemId);
    await turnAround(it);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1 });
    expect(asked().map(({ path }) => path)).toEqual(["src/cache.ts", ...others.slice(0, 5)]);
    expect(asked().map(({ linesSince }) => linesSince.length > 0)).toEqual([
      true,
      ...Array.from({ length: 5 }, () => false),
    ]);
  });
});

describe("what a judgment is shown of the files of a lesson (ADR-1071)", () => {
  const files = () => judged[0]!.material.files;

  it("shows the lines a removed file lost, and those a new file brought", async () => {
    const it = await project();
    const itemId = await write(it.storage, {
      scope: { paths: ["src/cache.ts", "src/new.ts"], actions: [] },
    });
    await it.reach(itemId);
    await it.land("2026-12-02T12:00:00Z", "src/new.ts", "dropOldest();\n");
    await it.remove("2026-12-02T13:00:00Z", "src/cache.ts");
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1 });
    expect(files().map(({ path, exists }) => [path, exists])).toEqual([
      ["src/cache.ts", false],
      ["src/new.ts", true],
    ]);
    expect(files()[0]!.linesSince).toContain("-   return entries.shift();");
    expect(files()[1]!.linesSince).toContain("+ dropOldest();");
  });

  it("calls no line new for an entry older than the branch's first commit", async () => {
    const it = await project();
    const others = Array.from({ length: 8 }, (_, index) => `src/a${index}.ts`);
    const itemId = await write(it.storage, {
      recordedAt: "2026-11-30T00:00:00.000Z",
      scope: { paths: ["src/cache.ts", ...others], actions: [] },
    });
    await it.reach(itemId);
    answers();
    await pass(it.storage, WRITTEN);
    await turnAround(it);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1 });
    expect(files().map(({ path, linesSince }) => [path, linesSince])).toEqual(
      ["src/cache.ts", ...others.slice(0, 5)].map((path) => [path, []]),
    );
  });

  it("shares the room for lines evenly, so a file that changed much hides no other", async () => {
    const it = await project();
    const paths = ["src/a.ts", "src/b.ts", "src/c.ts"];
    for (const path of paths) await it.land(START, path, "dropOldest();\n");
    const itemId = await write(it.storage, { scope: { paths, actions: [] } });
    await it.reach(itemId);
    const text = Array.from({ length: 200 }, (_, index) =>
      `dropOldest(${index});`.padEnd(100, "/"),
    );
    for (const path of paths) await it.land("2026-12-02T12:00:00Z", path, text.join("\n"));
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1 });
    const shown = files().map(({ linesSince }) => linesSince.join("").length);
    expect(shown.reduce((sum, length) => sum + length, 0)).toBeLessThanOrEqual(7_000);
    for (const length of shown) expect(length).toBeGreaterThan(2_000);
  });

  it("takes no line for moved because the entry now names other words", async () => {
    const it = await project();
    const far = `${CACHE}${"\n".repeat(9)}export const mostEntries = 5;\n`;
    await it.land(START, "src/cache.ts", far);
    await it.reach(await write(it.storage));
    answers();
    expect(await pass(it.storage, WRITTEN)).toMatchObject({ calls: 0, due: 0 });
    const rewritten = {
      text: "mostEntries bounds the cache.",
      recordedAt: "2026-12-02T01:00:00.000Z",
    };
    await it.reach(await write(it.storage, rewritten));
    expect(await pass(it.storage, "2026-12-02T02:00:00.000Z")).toMatchObject({ calls: 0, due: 0 });
    await it.land("2026-12-02T12:00:00Z", "src/cache.ts", `// a new head\n${far}`);
    expect(await pass(it.storage)).toMatchObject({ calls: 0, due: 0 });
  });
});

describe("a lesson that is out of date in part (ADR-1087)", () => {
  const OUTDATED = "drops the oldest entry first";

  /** A lesson of two parts, judged with `given` after the line of its first part moved. */
  async function judgedPart(...given: object[]) {
    const it = await project();
    const itemId = await write(it.storage, { text: TWO_PARTS });
    await it.reach(itemId);
    await turnAround(it);
    answers(...given);
    return { ...it, itemId, result: await pass(it.storage) };
  }

  const marksOf = async ({ storage, itemId }: { storage: ProjectStorage; itemId: string }) =>
    ((await live(storage, itemId)).outdatedParts ?? []).map(({ words }) => words);

  it("marks the words two separate judgments find no longer so, and keeps delivering the entry", async () => {
    const it = await judgedPart(partly(`dropOldest() ${OUTDATED}`), partly(OUTDATED));
    expect(it.result).toMatchObject({ calls: 2, rested: 0, kept: 1, marked: 1 });
    const entry = await live(it.storage, it.itemId);
    expect(entry).toMatchObject({
      text: TWO_PARTS,
      outdatedParts: [{ words: OUTDATED, shown: { in: "src/cache.ts", quote: QUOTE }, at: LATER }],
      recordedAt: LATER,
      writtenAt: WRITTEN,
    });
    expect(entry.dormant ?? null).toBeNull();
    expect(await readEffectNotices(it.root)).toEqual([]);
    // The mark is no new ground: nothing is asked until a line moves.
    await it.reach(it.itemId);
    answers();
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 0, due: 0 });
  });

  it("marks nothing on one judgment, or on two that name different words", async () => {
    for (const second of [says("keep"), partly("Copy the entries before a loop"), says("unsure")]) {
      const it = await judgedPart(partly(OUTDATED), second);
      expect(it.result).toMatchObject({ calls: 2, rested: 0, kept: 1, marked: 0 });
      expect(await live(it.storage, it.itemId)).toMatchObject({ recordedAt: WRITTEN });
    }
  });

  it("only marks an entry that one judgment finds of no use and the other of some", async () => {
    for (const given of [
      [CHANGED, partly(OUTDATED)],
      [partly(OUTDATED), CHANGED],
    ]) {
      const it = await judgedPart(...given);
      expect(it.result).toMatchObject({ rested: 0, marked: 1 });
      expect(await marksOf(it)).toEqual([OUTDATED]);
    }
  });

  const SUBJECT = "drop the newest";
  /** The words are marked, and only the subject of the commit that changed the line showed it. */
  const markedBySubject = () => judgedPart(partly(OUTDATED, SUBJECT), partly(OUTDATED, SUBJECT));

  it("takes a mark off when two judgments find its words so again, whatever showed it", async () => {
    const it = await markedBySubject();
    expect(await marksOf(it)).toEqual([OUTDATED]);
    await it.land(LATER, "src/cache.ts", CACHE, "put the order back");
    answers(keepsWith(1), keepsWith());
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 2, unmarked: 0 });
    expect(await marksOf(it)).toEqual([OUTDATED]);
    // The question shows the mark, and the lines, though none differs from when it was written.
    expect(judged.map(({ marks }) => marks)).toEqual([[OUTDATED], [OUTDATED]]);
    expect(judged[0]!.material.files[0]).toMatchObject({
      changesSince: ["2026-12-03 put the order back", `2026-12-02 ${SUBJECT}`],
      linesSince: ["  export function dropOldest() {", "    return entries.shift();", "  }"],
    });
    await it.land(WEEK_AFTER_LATER, "src/cache.ts", CACHE.replace("}", "  log();\n}"), "log");
    answers(keepsWith(1), keepsWith(1));
    expect(await pass(it.storage, TWO_WEEKS_AFTER_LATER)).toMatchObject({
      calls: 2,
      kept: 1,
      unmarked: 1,
    });
    expect((await live(it.storage, it.itemId)).outdatedParts).toBeNull();
    expect((await live(it.storage, it.itemId)).writtenAt).toBe(WRITTEN);
  });

  it("keeps a mark when later commits push what showed it out of the question", async () => {
    const it = await markedBySubject();
    const line = `export function dropOldest() {\n  ${QUOTE}\n`;
    for (let count = 0; count < 8; count += 1)
      await it.land(LATER, "src/cache.ts", `${line}  log(${count});\n}\n`, `log ${count}`);
    answers(keepsWith());
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({
      calls: 1,
      kept: 1,
      unmarked: 0,
    });
    expect(judged[0]!.material.files[0]!.changesSince.join()).not.toContain(SUBJECT);
    expect(await marksOf(it)).toEqual([OUTDATED]);
  });

  it("marks another part beside the first, and takes off only the one that is so again", async () => {
    const it = await judgedPart(partly(OUTDATED), partly(OUTDATED));
    const first = await live(it.storage, it.itemId);
    const line = `export function dropOldest() {\n  ${QUOTE}\n`;
    await it.land(LATER, "src/cache.ts", `${line}  log();\n}\n`);
    // Words marked already raise no doubt: one answer, and no new version.
    answers({ ...partly(OUTDATED), soNow: [] });
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 1, marked: 0 });
    expect(await live(it.storage, it.itemId)).toEqual(first);
    await it.land(WEEK_AFTER_LATER, "src/cache.ts", `${line}  log(1);\n}\n`);
    const second = "Copy the entries before a loop drops them.";
    answers({ ...partly(second), soNow: [] }, { ...partly(second), soNow: [] });
    expect(await pass(it.storage, TWO_WEEKS_AFTER_LATER)).toMatchObject({ calls: 2, marked: 1 });
    expect(await marksOf(it)).toEqual([OUTDATED, second]);
    const last = "2026-12-24T00:00:00.000Z";
    await it.land(TWO_WEEKS_AFTER_LATER, "src/cache.ts", CACHE.replace("}", "  log(1);\n}"));
    answers(keepsWith(1), keepsWith(1));
    expect(await pass(it.storage, last)).toMatchObject({ marked: 0, unmarked: 1 });
    expect(await marksOf(it)).toEqual([second]);
  });

  it("drops the mark when the agent writes the subject again, and does not ask again", async () => {
    const it = await judgedPart(partly(OUTDATED), partly(OUTDATED));
    await write(it.storage, { text: TWO_PARTS, recordedAt: WEEK_AFTER_LATER });
    expect((await live(it.storage, it.itemId)).outdatedParts).toBeUndefined();
    answers();
    expect(await pass(it.storage, TWO_WEEKS_AFTER_LATER)).toMatchObject({ calls: 0 });
  });

  it("compares an entry with when its words were written, whatever Lervo marked on it since", async () => {
    const it = await project();
    const itemId = await write(it.storage);
    await turnAround(it);
    // Held against a rule and released again before anything looked at its ground.
    const marks = [{ ruleIds: ["rule_1"], ruleSetDigest: "sha256:1", checkedAt: LATER }, null];
    for (const [index, heldAgainstCanon] of marks.entries()) {
      const [stored] = (await readAgentMemory(it.storage, null)).entries;
      const at = `2026-12-02T1${3 + index}:00:00.000Z`;
      await recordAgentMemory(it.storage, {
        entry: agentMemoryRemarked(stored!.entry, { heldAgainstCanon }, at),
        checkEvidence: async () => ({ verdict: "verified" }),
        expectedContentHash: stored!.contentHash,
      });
    }
    expect(await live(it.storage, itemId)).toMatchObject({
      heldAgainstCanon: null,
      recordedAt: "2026-12-02T14:00:00.000Z",
    });
    await it.reach(itemId);
    answers(CHANGED, CHANGED);
    expect(await pass(it.storage)).toMatchObject({ calls: 2, rested: 1 });
    expect(judged[0]!.material.lesson.writtenAt).toBe(WRITTEN);
  });
});

describe("memory whose ground moved (ADR-1071)", () => {
  it("rests an entry that two separate judgments find out of date, and says what showed it", async () => {
    const it = await project();
    const itemId = await write(it.storage);
    await it.reach(itemId);
    await turnAround(it);
    answers(CHANGED, CHANGED);
    expect(await pass(it.storage)).toMatchObject({
      calls: 2,
      rested: 1,
      kept: 0,
      ended: "none_due",
    });
    expect(await live(it.storage, itemId)).toMatchObject({
      text: lesson().text,
      dormant: {
        reason: "outdated",
        verdict: "changed",
        shown: { in: "src/cache.ts", quote: QUOTE },
      },
    });
    expect(await readEffectNotices(it.root)).toMatchObject([
      { effect: "agent_memory_dormant", targets: [itemId, "src/cache.ts"] },
    ]);
    // Two calls of their own, each shown the line as it is now and what changed it.
    expect(new Set(judged.map(({ asking }) => asking)).size).toBe(2);
    expect(judged[0]!.material.files).toEqual([
      {
        path: "src/cache.ts",
        exists: true,
        changesSince: ["2026-12-02 drop the newest"],
        linesSince: [
          "  export function dropOldest() {",
          `+   ${QUOTE}`,
          "  }",
          "…",
          "-   return entries.shift();",
        ],
      },
    ]);
    expect(governed.mock.calls[0]![0].call.purpose).toBe(AGENT_MEMORY_GROUND_PURPOSE);
  });

  it("keeps an entry when the second judgment does not agree, or names nothing it was shown", async () => {
    const it = await project();
    const itemId = await write(it.storage);
    await it.reach(itemId);
    await turnAround(it);
    answers(CHANGED, says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 2, rested: 0, kept: 1 });
    expect((await live(it.storage, itemId)).dormant ?? null).toBeNull();
    // Settled on this ground: nothing is asked until it moves, and then from the first question on.
    answers();
    expect(await pass(it.storage)).toMatchObject({ calls: 0, ended: "none_due" });
    await it.land(LATER, "src/cache.ts", "// dropOldest is gone\n");
    answers(says("changed", "src/cache.ts", "words that are not in the file"));
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({
      calls: 1,
      rested: 0,
      kept: 1,
      unproven: 1,
    });
  });

  it("asks only when a line around what the entry names moved, and never about one that reached nobody", async () => {
    const it = await project();
    const itemId = await write(it.storage);
    await turnAround(it);
    answers();
    expect(await pass(it.storage)).toMatchObject({ calls: 0, due: 0 });
    await it.reach(itemId);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1 });
    const text = `export function dropOldest() {\n  ${QUOTE}\n}\n// far from it\n`;
    await it.land(LATER, "src/cache.ts", text);
    answers();
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 0, due: 0 });
    await it.land(LATER, "src/cache.ts", text.replace("  return", "  if (full) return"));
    answers(says("unsure"));
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({
      calls: 1,
      kept: 1,
      unsure: 1,
    });
  });

  it("asks when work an entry names ends, and that the work ended rests nothing by itself", async () => {
    const it = await project();
    const now = WRITTEN;
    const work = { itemId: named, title: "Order the cache", doneWhen: "It is ordered" };
    const move = (decide: Parameters<typeof moveWork>[1]) =>
      expect(moveWork(it.storage, decide, { now }).ok).toBe(true);
    move((ledger) => assignWork(ledger, { ...work, by: agent, to: agent, after: [], now }));
    // One entry names it by the first characters of its ID, one says nothing else.
    const ids = [
      await write(it.storage, { text: `Check the order twice (${named.slice(0, 12)}).` }),
      await write(it.storage, { subject: "state", text: `Waits for ${named}.` }),
    ];
    await it.reach(...ids);
    answers();
    expect(await pass(it.storage)).toMatchObject({ calls: 0 });
    move((ledger) => dropWork(ledger, { itemId: named, by: agent, aside: false }));
    // The one that reached a session last goes first.
    answers(says("over", named), says("over", named), says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 3, rested: 1, kept: 1 });
    expect(judged[0]!.material.work).toEqual([
      { id: named, state: "cancelled", title: work.title, finishedWhen: work.doneWhen },
    ]);
    expect((await live(it.storage, ids[1]!)).dormant).toMatchObject({
      verdict: "over",
      shown: { in: named, quote: "" },
    });
    expect((await live(it.storage, ids[0]!)).dormant ?? null).toBeNull();
  });

  it("shows no line older than an entry whose own change waits to land, and asks again once it landed", async () => {
    const it = await project();
    const now = WRITTEN;
    const work = { itemId: named, title: "Drop the newest", doneWhen: "The newest goes first" };
    moveWork(
      it.storage,
      (ledger) => assignWork(ledger, { ...work, by: agent, to: agent, after: [], now }),
      { now },
    );
    moveWork(it.storage, (ledger) => dropWork(ledger, { itemId: named, by: agent, aside: false }), {
      now,
    });
    // Written as its work ends, while the branch still holds the line its change replaces.
    const text = `dropOldest() drops the newest entry now (${named}).`;
    const itemId = await write(it.storage, { text });
    await it.reach(itemId);
    const older = says("changed", "src/cache.ts", "return entries.shift();");
    answers(older);
    expect(await pass(it.storage)).toMatchObject({ calls: 1, rested: 0, kept: 1, unproven: 1 });
    expect(judged[0]!.material.files).toEqual([
      { path: "src/cache.ts", exists: true, changesSince: [], linesSince: [] },
    ]);
    // Another commit than the entry's own brings the change, as after a rebase.
    await turnAround(it, "2026-12-04T00:00:00Z");
    answers(says("keep"));
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 1, rested: 0 });
    expect(judged[0]!.material.files[0]!.linesSince).toContain(`+   ${QUOTE}`);
    expect((await live(it.storage, itemId)).dormant ?? null).toBeNull();
  });

  it("asks for moved lines at most once a week, and for ended work at once", async () => {
    const it = await project();
    const itemId = await write(it.storage, { text: `dropOldest() waits for ${named}.` });
    const now = WRITTEN;
    const work = { itemId: named, title: "Order", doneWhen: "Ordered", after: [], now };
    moveWork(it.storage, (ledger) => assignWork(ledger, { ...work, by: agent, to: agent }), {
      now,
    });
    await it.reach(itemId);
    await turnAround(it);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1 });
    await it.land(LATER, "src/cache.ts", "// dropOldest is gone\n");
    answers();
    expect(await pass(it.storage, "2026-12-09T23:59:59.000Z")).toMatchObject({ calls: 0, due: 0 });
    answers(says("keep"));
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 1, kept: 1 });
    // Its lines move and its work ends within the same week: the end does not wait.
    await it.land(LATER, "src/cache.ts", "// dropOldest is back\n");
    answers();
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 0 });
    moveWork(it.storage, (ledger) => dropWork(ledger, { itemId: named, by: agent, aside: false }), {
      now,
    });
    answers(says("keep"));
    expect(await pass(it.storage, WEEK_AFTER_LATER)).toMatchObject({ calls: 1, kept: 1 });
  });

  it("asks nothing for a file that changed without a line that carries a name the entry uses", async () => {
    const it = await project();
    const unnamed = await write(it.storage, { text: "Order matters here." });
    const landing = await write(it.storage, { subject: "new", text: "keepNewest() is the rule." });
    await it.reach(unnamed, landing);
    await it.land("2026-12-02T12:00:00Z", "src/cache.ts", "one\n");
    answers();
    expect(await pass(it.storage)).toMatchObject({ calls: 0, due: 0 });
    // The lines the entry names land after it was written; that contradicts nothing it says.
    await it.land(LATER, "src/cache.ts", "export const keepNewest = 1;\n");
    expect(await pass(it.storage)).toMatchObject({ calls: 0, due: 0 });
    await it.land(LATER, "src/cache.ts", "export const keepNewest = 2;\n");
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1 });
    expect(judged[0]!.material.lesson.subject).toBe("new");
  });

  it("compares an entry it sees first with the lines the branch held when it was written", async () => {
    const it = await project();
    await it.land("2026-12-01T12:00:00Z", "src/cache.ts", `${CACHE}// dropOldest, first note\n`);
    const before = await write(it.storage, { recordedAt: "2026-12-01T06:00:00.000Z" });
    const after = await write(it.storage, { subject: "after" });
    const oldest = await write(it.storage, {
      subject: "oldest",
      recordedAt: "2026-11-30T00:00:00.000Z",
    });
    await it.reach(before, after, oldest);
    // The branch moved on for all three; only one was written over other lines than those of now.
    await it.land("2026-12-02T12:00:00Z", "src/other.ts", "one\n");
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1, due: 0 });
    expect(judged[0]!.material.lesson.writtenAt).toBe("2026-12-01T06:00:00.000Z");
  });

  it("does not judge again the words its agent recorded again, until their ground moves", async () => {
    const it = await project();
    const itemId = await write(it.storage, { text: `dropOldest() waits for ${named}.` });
    const now = WRITTEN;
    const work = { itemId: named, title: "Order", doneWhen: "Ordered", after: [], now };
    moveWork(it.storage, (ledger) => assignWork(ledger, { ...work, by: agent, to: agent }), {
      now,
    });
    moveWork(it.storage, (ledger) => dropWork(ledger, { itemId: named, by: agent, aside: false }), {
      now,
    });
    await it.reach(itemId);
    answers(says("over", named), says("over", named));
    expect(await pass(it.storage)).toMatchObject({ rested: 1 });
    answers();
    expect(await pass(it.storage)).toMatchObject({ calls: 0 });
    await write(it.storage, { text: `dropOldest() waits for ${named}.`, recordedAt: LATER });
    expect((await live(it.storage, itemId)).dormant ?? null).toBeNull();
    expect(await pass(it.storage)).toMatchObject({ calls: 0, due: 0 });
    await turnAround(it, LATER);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1 });
  });

  it("goes on where a pass was cut: a doubt is kept, and a call that failed waits longer each time", async () => {
    const it = await project();
    const itemId = await write(it.storage);
    await it.reach(itemId);
    await turnAround(it);
    answers({ failed: true });
    expect(await pass(it.storage)).toMatchObject({ calls: 1, failed: 1, due: 0 });
    answers();
    expect(await pass(it.storage, "2026-12-03T00:09:59.000Z")).toMatchObject({ calls: 0 });
    answers({ failed: true });
    expect(await pass(it.storage, "2026-12-03T00:10:00.000Z")).toMatchObject({ failed: 1 });
    answers();
    expect(await pass(it.storage, "2026-12-03T00:29:59.000Z")).toMatchObject({ calls: 0 });
    // A refused call leaves the entry due; so does a deferral, after the first judgment too.
    answers("knowledge_foreground_yield", CHANGED, "knowledge_provider_paused");
    expect(await pass(it.storage, "2026-12-03T00:30:00.000Z")).toMatchObject({
      calls: 1,
      noGap: 1,
      due: 1,
      ended: "deferred",
      deferral: "knowledge_provider_paused",
    });
    const first = judged[0]!.asking;
    answers(CHANGED);
    expect(await pass(it.storage, "2026-12-03T00:31:00.000Z")).toMatchObject({
      calls: 1,
      rested: 1,
    });
    expect(judged[0]!.asking).not.toBe(first);
  });

  it("ends without a failure when the resident stops during a call", async () => {
    const it = await project();
    await it.reach(await write(it.storage));
    await turnAround(it);
    const controller = new AbortController();
    answers(async () => {
      controller.abort();
      return { cut: true };
    });
    expect(await pass(it.storage, LATER, controller.signal)).toMatchObject({
      calls: 0,
      failed: 0,
      due: 1,
      ended: "deferred",
      deferral: "knowledge_cancelled",
    });
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1, kept: 1 });
  });

  it("leaves a version written while the old one was judged", async () => {
    const it = await project();
    const itemId = await write(it.storage);
    await it.reach(itemId);
    await turnAround(it);
    const text = "dropOldest() drops the newest entry since #12.";
    answers(CHANGED, async () => {
      await write(it.storage, { text, recordedAt: LATER });
      return CHANGED;
    });
    expect(await pass(it.storage)).toMatchObject({ calls: 2, rested: 0, failed: 0 });
    const now = await live(it.storage, itemId);
    expect(now.text).toBe(text);
    expect(now.dormant ?? null).toBeNull();
  });

  it("reads every file again when the commit it last looked at is gone, and keeps no line of one", async () => {
    const it = await project();
    await it.reach(await write(it.storage));
    answers();
    expect(await pass(it.storage)).toMatchObject({ calls: 0 });
    const path = resolve(it.root, ".lervo/state/knowledge/agent-memory/ground.json");
    const kept = await readFile(path, "utf8");
    expect(kept).not.toContain("entries.shift");
    await writeFile(path, kept.replace(/"tip": ?"[0-9a-f]+"/u, `"tip": "${"f".repeat(40)}"`));
    await turnAround(it);
    answers(says("keep"));
    expect(await pass(it.storage)).toMatchObject({ calls: 1 });
  });
});
