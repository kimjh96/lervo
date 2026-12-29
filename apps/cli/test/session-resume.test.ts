import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { WorkstreamSnapshot } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { type SessionCheckpoint, writeSessionCheckpoint } from "../src/session-checkpoint.js";
import { writeSessionNames } from "../src/session-names.js";
import { checkpointToResume, resumeSections, type ResumeInput } from "../src/session-resume.js";
import { readResumeSections, type ResumeReadInput } from "../src/session-resume-read.js";
import { RESUME_WORDS } from "../src/session-resume-words.js";

/** The restored state as the start shows it when all of it fits. */
const resumeText = (input: ResumeInput) =>
  resumeSections(input)
    ?.map((section) => section.text)
    .join("\n\n") ?? null;

const RESUME_CLOSING = RESUME_WORDS.en.closing;
const RESUME_HEADINGS = RESUME_WORDS.en.heading;

const checkpoint = (over: Partial<SessionCheckpoint>): SessionCheckpoint => ({
  schemaVersion: 1,
  provider: "claude",
  sessionId: "s-old",
  agentId: "agt_juno",
  worktree: "/work/juno",
  at: "2026-12-06T01:00:00.000Z",
  trigger: "stop",
  lastMessage: "CI를 지켜보는 중입니다. 통과하면 #1230을 머지합니다.",
  commands: [{ text: "gh pr checks 1230 --watch", status: "succeeded" }],
  background: ["gh pr checks 1230 --watch"],
  records: ["pli_0123456789abcdef01234567"],
  ...over,
});

const snapshot = {
  workstreamId: "wks_1",
  revision: 7,
  status: "active",
  title: "Juno: memory handover",
  objective: "Ship ADR-0726 decision 0.",
  nextActions: ["Merge #1230 once CI is green", "Run the compaction probes"],
  blockers: [],
  references: [],
  updatedAt: "2026-12-06T00:30:00.000Z",
} as unknown as WorkstreamSnapshot;

describe("the agent's restored working state (ADR-0726 decision 0)", () => {
  it("resumes this session's own checkpoint, else only an ended session of the agent in this checkout", () => {
    const now = Date.parse("2026-12-06T01:05:00.000Z");
    const own = checkpoint({ sessionId: "s-now" });
    const ended = checkpoint({ sessionId: "s-old", endedAt: "2026-12-06T01:01:00.000Z" });
    const elsewhere = checkpoint({ sessionId: "s-far", worktree: "/work/other", endedAt: "x" });
    const input = { sessionId: "s-now", agentId: "agt_juno", worktree: "/work/juno", now };
    expect(checkpointToResume([ended, own], input)).toBe(own);
    expect(checkpointToResume([elsewhere, ended], { ...input, sessionId: "s-new" })).toBe(ended);
    // A session with no agent resumes only its own.
    expect(checkpointToResume([ended], { ...input, sessionId: "s-new", agentId: null })).toBeNull();
    // A live session is never resumed by another; one silent past the live window is.
    const live = checkpoint({ sessionId: "s-live" });
    expect(checkpointToResume([live], { ...input, sessionId: "s-new" })).toBeNull();
    const silent = checkpoint({ sessionId: "s-silent", at: "2026-12-05T20:00:00.000Z" });
    expect(checkpointToResume([silent], { ...input, sessionId: "s-new" })).toBe(silent);
  });

  it("reads as the agent's own state and plan, and closes by telling it to continue", () => {
    const text = resumeText({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [checkpoint({ endedAt: "2026-12-06T01:02:00.000Z" })],
      workstream: { snapshot, freshness: { head: "b", commitsSince: 0, workChangedSince: 0 } },
      work: ["Lervo work: 1 is yours (`lervo work list`).", '- pli_1 "Merge #1230": yours to do'],
      now: Date.parse("2026-12-06T01:05:00.000Z"),
    })!;
    expect(text.startsWith(RESUME_HEADINGS.startup)).toBe(true);
    expect(text).toContain("What you were doing (in your previous session s-old");
    expect(text).toContain("CI를 지켜보는 중입니다");
    expect(text).toContain("- You last ran: `gh pr checks 1230 --watch` (succeeded)");
    expect(text).toContain(
      "You started in the background, and may still be waiting on: `gh pr checks 1230 --watch`. Check whether each still runs.",
    );
    expect(text).toContain("Your plan (workstream revision 7, current)");
    expect(text).toContain("- Your next step 1: Merge #1230 once CI is green");
    expect(text).toContain("- Your next step 2: Run the compaction probes");
    expect(text).toContain('- pli_1 "Merge #1230": yours to do');
    expect(text.endsWith(RESUME_CLOSING)).toBe(true);
  });

  it("marks a moved workstream stale with what changed, instead of withholding it", () => {
    const text = resumeText({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [],
      workstream: { snapshot, freshness: { head: "c", commitsSince: 3, workChangedSince: 2 } },
      work: [],
    })!;
    expect(text).toContain(
      "Your plan (workstream revision 7, stale: 3 commits since it was written; 2 of your work records changed since)",
    );
    expect(text).toContain("- Your next step 1: Merge #1230 once CI is green");
  });

  it("lists a live session of the agent instead of resuming it, with the records it is on", () => {
    const now = Date.parse("2026-12-06T01:05:00.000Z");
    const text = resumeText({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [
        // The same agent and checkout, five minutes ago, and not ended: still at work.
        checkpoint({ sessionId: "s-live", at: "2026-12-06T01:00:00.000Z" }),
        checkpoint({ sessionId: "s-ended", endedAt: "2026-12-06T00:59:00.000Z" }),
        checkpoint({
          sessionId: "s-stale",
          worktree: "/work/side",
          at: "2026-12-05T01:00:00.000Z",
        }),
      ],
      workstream: null,
      work: [],
      now,
    })!;
    const [leftOff, others] = [
      text.slice(text.indexOf("What you were doing"), text.indexOf("You are also working")),
      text.slice(text.indexOf("You are also working")),
    ];
    expect(leftOff).toContain("in your previous session s-ended");
    expect(leftOff).not.toContain("s-live");
    expect(others).toContain(
      "You are also working in other sessions right now; do not repeat their steps:",
    );
    expect(others).toContain("- Session s-live");
    expect(others).toContain("; on pli_0123456789abcdef01234567");
    expect(text).not.toContain("s-stale");
    expect(
      resumeText({
        sessionId: "s",
        agentId: null,
        worktree: "/w",
        checkpoints: [],
        workstream: null,
        work: [],
      }),
    ).toBeNull();
  });

  it("stays within its share however long the workstream", () => {
    const long = {
      ...snapshot,
      nextActions: Array.from({ length: 32 }, (_, i) => `step ${i} ${"y".repeat(900)}`),
    };
    const sections = resumeSections({
      sessionId: "s",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [checkpoint({ lastMessage: "z".repeat(600) })],
      workstream: {
        snapshot: long as WorkstreamSnapshot,
        freshness: { head: "b", commitsSince: 0, workChangedSince: 0 },
      },
      work: [],
    })!;
    const plan = sections.find((section) => section.kind === "plan")!;
    // Its share, and the line that counts the steps left out.
    expect(plan.text.length).toBeLessThanOrEqual(760);
    expect(plan.text).toMatch(/\(\d+ more not shown\)$/u);
    expect(sections.map((section) => section.kind)).toEqual([
      "left_off",
      "left_off",
      "plan",
      "left_off",
    ]);
    expect(sections.at(-1)?.text).toBe(RESUME_CLOSING);
  });

  it("speaks the conversation's language: a Korean room gets the block in Korean (rule_c57d6e8b)", () => {
    const text = resumeText({
      sessionId: "s-now",
      source: "compact",
      agentId: "agt_juno",
      worktree: "/work/juno",
      language: "ko",
      checkpoints: [checkpoint({ sessionId: "s-now", trigger: "pre_compact" })],
      workstream: { snapshot, freshness: { head: "c", commitsSince: 2, workChangedSince: 0 } },
      work: [],
      now: Date.parse("2026-12-06T01:05:00.000Z"),
    })!;
    expect(text.startsWith(RESUME_WORDS.ko.heading.compact)).toBe(true);
    expect(text).toContain("하던 일 (컨텍스트가 압축되기 직전");
    expect(text).toContain("- 마지막으로 한 말: CI를 지켜보는 중입니다.");
    expect(text).toContain("`gh pr checks 1230 --watch` (성공)");
    expect(text).toContain("계획 (workstream 판 7, 낡음: 작성한 뒤 커밋 2개)");
    expect(text).toContain("- 다음 단계 1: Merge #1230 once CI is green");
    // The last words before the agent writes again are the conversation's.
    expect(text.endsWith(RESUME_WORDS.ko.closing)).toBe(true);
    // A repository whose policy names no conversation language keeps English.
    const english = resumeText({
      sessionId: "s-now",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [checkpoint({ sessionId: "s-now" })],
      workstream: null,
      work: [],
    })!;
    expect(english.endsWith(RESUME_WORDS.en.closing)).toBe(true);
  });
});

it("shows under each open work who said what on it, in the conversation's language (ADR-0726 decision 1)", () => {
  const item = "pli_0123456789abcdef01234567";
  const base = {
    sessionId: "s-now",
    agentId: "agt_juno",
    worktree: "/work/juno",
    checkpoints: [],
    workstream: null,
    work: ["Lervo work: 1 is yours (`lervo work list`).", `- ${item} "Fix the cap": yours to do`],
    exchanges: new Map([
      [
        item,
        [
          { from: "Yuna", cause: "assigned", at: "t1", text: "Bound memory by flow." },
          { from: "Bora", cause: "problem", at: "t2", text: "A cap evicts useful entries." },
          { from: "Juno", cause: "whatever", at: "t3", text: "Fixed in abc." },
        ],
      ],
    ]),
  };
  const english = resumeText(base)!;
  expect(english).toContain(
    `- ${item} "Fix the cap": yours to do\n  - Bora found a problem (t2): A cap evicts useful entries.\n  - Juno changed it (t3): Fixed in abc.`,
  );
  expect(english).not.toContain("Bound memory by flow.");
  const korean = resumeText({ ...base, language: "ko" })!;
  expect(korean).toContain("  - Bora: 문제를 찾음 (t2): A cap evicts useful entries.");
});

describe("the names a session used (ADR-1095)", () => {
  const state = { agentId: "agt_juno", worktree: "/work/juno", workstream: null, work: [] };

  it("gives the latest names there is room for, as their own section", () => {
    const names = Array.from({ length: 400 }, (_, at) => `docs/file-${at}.md`);
    const found = resumeSections({
      ...state,
      sessionId: "s-now",
      source: "compact",
      checkpoints: [],
      names,
    })!.find((section) => section.kind === "names")!;
    const given = found.text.slice(found.text.lastIndexOf(": ") + 2);
    expect(given.length).toBeLessThanOrEqual(2_000);
    expect(given.split(", ")).toEqual(names.slice(0, given.split(", ").length));
    expect(found.text).toContain("latest first");
  });

  it("reads them only after an agent's compaction, and says why they do not reach up to it", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-resume-names-"));
    try {
      const namesDirectory = join(root, "names");
      const checkpointDirectory = join(root, "checkpoints");
      const keep = (at: string) =>
        writeSessionNames(
          "s-now",
          { schemaVersion: 1, at, offset: 9, names: ["pli_0123abcd", "docs/a.md"] },
          namesDirectory,
        );
      const names = async (over: Partial<ResumeReadInput> = {}) =>
        (
          await readResumeSections({
            sessionId: "s-now",
            source: "compact",
            agent: { agentId: "agt_juno", conversationId: null },
            root,
            worktree: root,
            checkpointDirectory,
            wordsDirectory: join(root, "words"),
            namesDirectory,
            ...over,
          })
        )?.find((section) => section.kind === "names")?.text;
      const compacted = checkpoint({ sessionId: "s-now", trigger: "pre_compact" });
      await writeSessionCheckpoint(compacted, checkpointDirectory);
      expect(await names()).toContain("(session_names_not_counted)");

      await keep("2026-12-06T01:00:01.000Z");
      expect(await names()).toMatch(/pli_0123abcd, docs\/a\.md$/u);
      expect(await names({ source: "resume" })).toBeUndefined();
      expect(await names({ agent: null })).toBeUndefined();
      expect(await names({ sessionId: "s-other" })).toBeUndefined();

      // The helper of this compaction did not start, or failed: the names are the last one's.
      await keep("2026-12-06T00:59:59.000Z");
      expect(await names()).toMatch(/pli_0123abcd, docs\/a\.md\n.*\(session_names_behind\)/u);

      await writeFile(join(namesDirectory, "claude-s-now.json"), "{ not json");
      expect(await names()).toContain("(session_names_unreadable)");

      await writeSessionCheckpoint({ ...compacted, provider: "codex" }, checkpointDirectory);
      await rm(join(checkpointDirectory, "claude-s-now.json"));
      expect(await names()).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
