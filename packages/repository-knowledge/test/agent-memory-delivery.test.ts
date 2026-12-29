import { KNOWLEDGE_EVENT_ITEM_LIMIT } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_ACK_LINE,
  AGENT_MEMORY_START_SHARE,
  agentMemoryRemarked,
  agentMemorySelectedBy,
  agentMemoryUnmergedLines,
  anchorKey,
  keepBesideCurrent,
  selectAgentMemoryAtStart,
  selectAgentMemoryForAction,
  selectAgentMemoryHandoff,
  selectAgentMemoryRecall,
  type AgentMemoryAnchorView,
  type AgentMemoryEntry,
  type Anchor,
  type DeliverableAgentMemory,
} from "../src/index.js";

const agentId = `agt_${"a".repeat(24)}`;
const here = `wsp_${"b".repeat(24)}`;
const pr = (number: number): Anchor => ({ kind: "pull_request", repository: "o/r", number });

function stored(index: number, overrides: Partial<AgentMemoryEntry> = {}): DeliverableAgentMemory {
  return {
    itemId: `memory_${index.toString(16).padStart(24, "0")}`,
    contentHash: `sha256:${index.toString(16).padStart(64, "0")}`,
    version: index,
    entry: {
      schemaVersion: 1,
      agentId,
      workspaceId: null,
      subject: `area/topic-${index}`,
      kind: "decision",
      text: `Decision ${index} for later work.`,
      scope: { paths: [], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      level: "agent",
      recordedAt: "2026-12-01T10:00:00.000Z",
      ...overrides,
    },
  };
}

const none = new Map<string, AgentMemoryAnchorView>();
const nothingGiven = { delivered: {}, before: {} };

describe("agent memory delivery (ADR-0693)", () => {
  it("starts with the entries' text: commitments, this conversation, then the newest (ADR-0726)", () => {
    const entries = [
      stored(1),
      stored(2, { workspaceId: here }),
      stored(3),
      stored(4, { kind: "commitment", closesOn: [pr(9)] }),
    ];
    const selection = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: here,
      characterLimit: 2000,
    });
    const lines = selection.text.split("\n");
    expect(lines.slice(1, -1).map((line) => line.replace(/: .*$/u, ""))).toEqual([
      "- commitment area/topic-4",
      "- decision area/topic-2",
      "- decision area/topic-3",
      "- decision area/topic-1",
    ]);
    // Each line carries its text and memory ID, and the block says how to count one as used.
    expect(lines[2]).toContain(`Decision 2 for later work. [${entries[1]!.itemId}]`);
    expect(lines.at(-1)).toBe(AGENT_MEMORY_ACK_LINE);
    expect(selection.loadedMemory.every((load) => load.form === "text")).toBe(true);
    expect(selection.deliveredText).toEqual(
      Object.fromEntries(entries.map((entry) => [entry.itemId, entry.contentHash])),
    );
  });

  it("ranks lessons on the files the session's work touches first, and leaves out ADR-0701's work-record entries", () => {
    const observed = {
      origin: "observed" as const,
      sessionDigest: null,
      workDigest: null,
      evidence: [],
    };
    const entries = [
      stored(1),
      stored(2, { workspaceId: here }),
      stored(3, { scope: { paths: ["apps/cli/src/work-*"], actions: [] } }),
      stored(4, { kind: "result", subject: "plan/0123456789abcdef01234567", source: observed }),
      stored(5, { kind: "feedback", subject: "review/0123456789abcdef01234567", source: observed }),
    ];
    const selection = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: here,
      characterLimit: 2000,
      relevantPaths: ["apps/cli/src/work-words-store.ts"],
    });
    expect(
      selection.text
        .split("\n")
        .slice(1, -1)
        .map((line) => line.replace(/: .*$/u, "")),
    ).toEqual(["- decision area/topic-3", "- decision area/topic-2", "- decision area/topic-1"]);
    expect(selection.text).not.toContain("plan/");
    expect(selection.text).not.toContain("review/");
  });

  // ADR-0885: a review's reason came after older entries, so the short room before an edit cut it.
  describe("what a review sent back", () => {
    const file = "apps/cli/src/work-words-store.ts";
    const scope = { paths: [file], actions: [] };
    const source = {
      origin: "observed" as const,
      sessionDigest: null,
      workDigest: null,
      evidence: [],
    };
    const sentBack = (index: number, subject: string, day: number) =>
      stored(index, {
        kind: "feedback",
        subject: `sent-back/${subject}`,
        text: `Reason ${index}. ${"x".repeat(300)}`,
        scope,
        source,
        recordedAt: `2026-12-0${day}T10:00:00.000Z`,
      });
    const older = Array.from({ length: 8 }, (_, index) =>
      stored(index + 1, { scope, text: "y".repeat(300) }),
    );
    const write = (path: string, delivered: Record<string, string> = {}) =>
      selectAgentMemoryForAction({
        entries: [...older, sentBack(10, "b", 1), sentBack(12, "a/2", 2), sentBack(11, "a", 2)],
        states: none,
        trigger: { kind: "write", paths: [path] },
        given: { delivered, before: {} },
        characterLimit: 1_300,
        aboveCharacterLimit: 1_300,
      });

    it("comes first before an edit of its files, the newest review first and its parts in order", () => {
      const loaded = write(file).loadedMemory.map(({ itemId }) => itemId);
      expect(loaded).toEqual([11, 12, 10].map((index) => stored(index).itemId));
      expect(write("apps/other.ts").loadedMemory).toEqual([]);
      // Once per session, so the next edit has room for the rest.
      const again = write(file, write(file).deliveredText).loadedMemory;
      expect(again[0]?.itemId).toBe(stored(1).itemId);
    });

    it("keeps its place when Lervo marks an older one later (ADR-1087)", () => {
      const old = sentBack(1, "b", 1);
      const at = "2026-12-05T10:00:00.000Z";
      const marked = { ...old, entry: agentMemoryRemarked(old.entry, { dormant: null }, at) };
      const { loadedMemory } = selectAgentMemoryForAction({
        entries: [marked, sentBack(2, "a", 2)],
        states: none,
        trigger: { kind: "write", paths: [file] },
        given: { delivered: {}, before: {} },
        characterLimit: 1_300,
        aboveCharacterLimit: 1_300,
      });
      expect(loadedMemory.map(({ itemId }) => itemId)).toEqual(
        [2, 1].map((index) => stored(index).itemId),
      );
    });

    it("comes before a check that failed on the file, which comes before the rest (ADR-0896)", () => {
      const check = stored(20, {
        kind: "feedback",
        subject: "failed-check/0123456789abcdef",
        text: 'Check "Test" failed.',
        scope,
        source,
        recordedAt: "2026-12-09T10:00:00.000Z",
      });
      const select = (path: string) =>
        selectAgentMemoryForAction({
          entries: [stored(1, { scope }), check, sentBack(10, "b", 1)],
          states: none,
          trigger: { kind: "write", paths: [path] },
          given: nothingGiven,
          characterLimit: 2_000,
          aboveCharacterLimit: 2_000,
        }).loadedMemory.map(({ itemId }) => itemId);
      expect(select(file)).toEqual([10, 20, 1].map((index) => stored(index).itemId));
      expect(select("apps/other.ts")).toEqual([]);
    });

    it("is named at a start only when the session's work touches its files", () => {
      const start = (relevantPaths: string[]) =>
        selectAgentMemoryAtStart({
          entries: [stored(1), sentBack(2, "a", 1)],
          states: none,
          conversationId: null,
          characterLimit: 2_000,
          relevantPaths,
        }).text;
      expect(start([file])).toContain("sent-back/a");
      expect(start(["apps/other.ts"])).not.toContain("sent-back/");
      expect(start([])).toContain("area/topic-1");
    });
  });

  it("selects no more entries than one delivery record names, at start and before a write (pli_dcd2902f)", () => {
    // Noel's start chose 314 entries and Bora's 323; the record names at most the contract's limit.
    const many = Array.from({ length: KNOWLEDGE_EVENT_ITEM_LIMIT + 58 }, (_, index) =>
      stored(index + 1, { scope: { paths: [], actions: ["edit"] } }),
    );
    const start = selectAgentMemoryAtStart({
      entries: many,
      states: none,
      conversationId: null,
      characterLimit: 2000,
    });
    // The newest come first, so the oldest are the ones left for a later delivery.
    expect(start.selectedMemoryIds).toEqual(
      many
        .slice(-KNOWLEDGE_EVENT_ITEM_LIMIT)
        .reverse()
        .map((entry) => entry.itemId),
    );
    expect(start.loadedMemory.length).toBeGreaterThan(0);
    expect(
      [...start.loadedMemory, ...start.omittedMemory].map((item) => item.itemId).sort(),
    ).toEqual([...start.selectedMemoryIds].sort());
    const write = selectAgentMemoryForAction({
      entries: many,
      states: none,
      trigger: { kind: "write", paths: ["apps/a.ts"] },
      given: nothingGiven,
      characterLimit: 1500,
      aboveCharacterLimit: 1500,
    });
    expect(write.selectedMemoryIds).toHaveLength(KNOWLEDGE_EVENT_ITEM_LIMIT);
    expect(write.omittedMemory.length).toBeLessThanOrEqual(KNOWLEDGE_EVENT_ITEM_LIMIT);
  });

  it("names an entry no check against canon settled, at start and with its text", () => {
    const unsettled = {
      ...stored(5, { scope: { paths: [], actions: ["merge"] } }),
      canonUnchecked: "check_failed",
    };
    expect(
      selectAgentMemoryAtStart({
        entries: [unsettled],
        states: none,
        conversationId: null,
        characterLimit: 2000,
      }).text,
    ).toContain("- decision area/topic-5 (unchecked against owner rules: check_failed)");
    expect(
      selectAgentMemoryForAction({
        entries: [unsettled],
        states: none,
        trigger: { kind: "action", action: "merge" },
        given: nothingGiven,
        characterLimit: 1500,
        aboveCharacterLimit: 1500,
      }).text,
    ).toContain("(unchecked against owner rules: check_failed): Decision 5 for later work.");
  });

  it("names a held entry at start, first and without its text, so its agent supersedes it", () => {
    const held = stored(6, {
      heldAgainstCanon: {
        ruleIds: ["rule_1234567890abcdef"],
        ruleSetDigest: `sha256:${"f".repeat(64)}`,
        checkedAt: "2026-12-01T11:00:00.000Z",
      },
    });
    const start = selectAgentMemoryAtStart({
      entries: [stored(1), held],
      states: none,
      conversationId: null,
      characterLimit: 2000,
    });
    expect(start.text.split("\n")[1]).toBe(
      `- decision area/topic-6 (held: owner rule rule_12345678 decides differently; supersede it) [${held.itemId}]`,
    );
    expect(start.text).not.toContain("Decision 6 for later work.");
    expect(start.loadedMemory[0]).toMatchObject({ itemId: held.itemId, form: "subject" });
    expect(start.deliveredText).not.toHaveProperty(held.itemId);
  });

  it("fills only its share of the start budget and names what it left out", () => {
    const entries = Array.from({ length: 30 }, (_, index) => stored(index + 1));
    const selection = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: null,
      characterLimit: 2000,
    });
    expect(selection.text.length).toBeLessThanOrEqual(AGENT_MEMORY_START_SHARE);
    expect(selection.loadedMemory.length + selection.omittedMemory.length).toBe(30);
    expect(selection.omittedMemory[0]).toMatchObject({ reason: "character_limit" });
    expect(
      selectAgentMemoryAtStart({ entries, states: none, conversationId: null, characterLimit: 0 })
        .text,
    ).toBe("");
  });

  it("names an entry whose text does not fit by its subject line while room is left (Bora, #1241)", () => {
    const long = (index: number) =>
      stored(index, {
        text: `${"A lesson long enough to fill a share. ".repeat(10).trim()} ${index}`,
      });
    const entries = [long(3), long(2), long(1)];
    const size = (index: number) =>
      `- decision area/topic-${index}: ${long(index).entry.text} [${long(index).itemId}]`.length;
    const subject = `- decision area/topic-1 [${long(1).itemId}]`;
    const header = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: null,
      characterLimit: 5000,
      share: 5000,
    }).text.split("\n")[0]!;
    // Room for two texts and the third's subject line, not three texts.
    const share =
      header.length +
      1 +
      size(3) +
      1 +
      size(2) +
      1 +
      subject.length +
      1 +
      AGENT_MEMORY_ACK_LINE.length;
    const selection = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: null,
      characterLimit: 5000,
      share,
    });
    expect(selection.loadedMemory.map(({ form }) => form)).toEqual(["text", "text", "subject"]);
    expect(selection.text.split("\n")).toContain(subject);
    expect(selection.deliveredText).not.toHaveProperty(long(1).itemId);
    expect(selection.text.length).toBeLessThanOrEqual(share);
    // With no room left even for the subject line, it is left out.
    const tight = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: null,
      characterLimit: 5000,
      share: share - 1,
    });
    expect(tight.omittedMemory).toEqual([{ itemId: long(1).itemId, reason: "character_limit" }]);
  });

  it("marks an entry whose anchor moved as stale, with the current state beside it", () => {
    const entry = stored(1, { anchors: [pr(888)] });
    const states = new Map([[anchorKey(pr(888)), { state: "stale" as const, note: "merged" }]]);
    const selection = selectAgentMemoryAtStart({
      entries: [entry],
      states,
      conversationId: null,
      characterLimit: 2000,
    });
    expect(selection.text).toContain("- decision area/topic-1 (stale: PR #888 merged)");
    expect(selection.loadedMemory).toEqual([
      { itemId: entry.itemId, form: "text", anchors: "stale" },
    ]);
  });

  it("names the words of an entry that are no longer so, beside its text (ADR-1087)", () => {
    const outdatedPart = {
      words: "Decision 1",
      shown: { in: "src/cache.ts", quote: "return entries.pop();" },
      at: "2026-12-02T10:00:00.000Z",
    };
    const second = { ...outdatedPart, words: "later work", shown: { in: "pli_1", quote: "" } };
    const entry = stored(1, {
      outdatedParts: [outdatedPart, second],
      scope: { paths: ["src/cache.ts"], actions: [] },
    });
    const line =
      '- decision area/topic-1 (no longer so, as src/cache.ts shows: "Decision 1"; as pli_1 shows: "later work"): Decision 1 for later work.';
    const given = { entries: [entry], states: none, characterLimit: 2000 };
    const asked = { ...given, aboveCharacterLimit: 2000 };
    expect(selectAgentMemoryAtStart({ ...given, conversationId: null }).text).toContain(line);
    const trigger = { kind: "read" as const, paths: ["src/cache.ts"] };
    expect(
      selectAgentMemoryForAction({ ...asked, trigger, given: { delivered: {}, before: {} } }).text,
    ).toContain(line);
    // Another session that got the entry before the mark gets it again, now with the mark.
    const before = { [entry.itemId]: stored(2).contentHash };
    expect(
      selectAgentMemoryForAction({ ...asked, trigger, given: { delivered: before, before: {} } })
        .text,
    ).toContain(line);
    const unmarked = selectAgentMemoryAtStart({
      ...given,
      entries: [stored(1, { outdatedParts: null })],
      conversationId: null,
    });
    expect(unmarked.text).toContain("- decision area/topic-1: Decision 1");
  });

  it("keeps the time and the marks of a text that another session's is kept beside (ADR-1087)", () => {
    const [written, markedAt] = ["2026-12-01T10:00:00.000Z", "2026-12-05T10:00:00.000Z"];
    const shown = { in: "src/cache.ts", quote: "return entries.pop();" };
    const outdatedParts = [{ words: "Decision 1", shown, at: markedAt }];
    const marked = agentMemoryRemarked(stored(1).entry, { outdatedParts }, markedAt);
    const other = { ...stored(1).entry, text: "Another text.", recordedAt: markedAt };
    const kept = keepBesideCurrent(marked, other, null);
    expect(kept.outdatedParts).toBeUndefined();
    expect(kept.unmerged).toMatchObject([{ recordedAt: written, outdatedParts }]);
    expect(agentMemoryUnmergedLines(kept)[0]).toBe(
      `  - also written ${written} (decision) (no longer so, as src/cache.ts shows: "Decision 1"): Decision 1 for later work.`,
    );
    const plain = keepBesideCurrent(stored(1).entry, other, null);
    expect(plain.unmerged![0]).not.toHaveProperty("outdatedParts");
  });

  it("gives an entry's text before the read or action its scope matches, once", () => {
    const entry = stored(1, { scope: { paths: ["packages/schemas/src/"], actions: ["merge"] } });
    const read = selectAgentMemoryForAction({
      entries: [entry],
      states: none,
      trigger: { kind: "read", paths: ["packages/schemas/src/event.ts"] },
      given: nothingGiven,
      characterLimit: 1500,
      aboveCharacterLimit: 1500,
    });
    expect(read.text).toContain("Decision 1 for later work.");
    expect(read.deliveredText).toEqual({ [entry.itemId]: entry.contentHash });
    expect(
      selectAgentMemoryForAction({
        entries: [entry],
        states: none,
        trigger: { kind: "action", action: "merge" },
        given: { delivered: read.deliveredText, before: {} },
        characterLimit: 1500,
        aboveCharacterLimit: 1500,
      }).text,
    ).toBe("");
    expect(
      selectAgentMemoryForAction({
        entries: [entry],
        states: none,
        trigger: { kind: "read", paths: ["apps/cli/src/main.ts"] },
        given: nothingGiven,
        characterLimit: 1500,
        aboveCharacterLimit: 1500,
      }).selectedMemoryIds,
    ).toEqual([]);
  });

  it("tells what a call selects from the entry, the trigger, and what was given alone", () => {
    const inScope = stored(1, { scope: { paths: ["packages/schemas/src/"], actions: ["merge"] } });
    const reads = (path: string) => ({ kind: "read" as const, paths: [path] });
    const read = reads("packages/schemas/src/event.ts");
    expect(agentMemorySelectedBy(inScope, read, nothingGiven)).toBe(true);
    expect(agentMemorySelectedBy(inScope, { kind: "action", action: "merge" }, nothingGiven)).toBe(
      true,
    );
    expect(agentMemorySelectedBy(inScope, reads("apps/cli/src/main.ts"), nothingGiven)).toBe(false);
    // Given in this version it is not selected again; a later version is.
    const given = { delivered: { [inScope.itemId]: inScope.contentHash }, before: {} };
    expect(agentMemorySelectedBy(inScope, read, given)).toBe(false);
    expect(
      agentMemorySelectedBy({ ...inScope, contentHash: stored(2).contentHash }, read, given),
    ).toBe(true);
    // An entry without a scope waits for a start or a recall, never for a call.
    expect(agentMemorySelectedBy(stored(3), read, nothingGiven)).toBe(false);
    // Nor does a call wake an entry that rests.
    const dormant = { reason: "retired" as const, at: "2026-12-01T10:30:00.000Z" };
    const resting = { ...inScope, entry: { ...inScope.entry, dormant } };
    expect(agentMemorySelectedBy(resting, read, nothingGiven)).toBe(false);
  });

  describe("a lesson for a folder (ADR-1074)", () => {
    const file = "apps/cli/src/a.ts";
    const read = { kind: "read" as const, paths: [file] };
    const write = { kind: "write" as const, paths: [file] };
    const folder = stored(1, { scope: { paths: ["apps/cli/src/"], actions: [] } });
    const before = (entry: DeliverableAgentMemory) => ({
      delivered: {},
      before: { [entry.itemId]: entry.contentHash },
    });

    it("comes with the first look inside it, and after an emptying only with a write there", () => {
      expect(agentMemorySelectedBy(folder, read, nothingGiven)).toBe(true);
      expect(agentMemorySelectedBy(folder, read, before(folder))).toBe(false);
      const program = { ...write, possible: true as const };
      expect(agentMemorySelectedBy(folder, program, nothingGiven)).toBe(true);
      expect(agentMemorySelectedBy(folder, program, before(folder))).toBe(false);
      expect(agentMemorySelectedBy(folder, write, before(folder))).toBe(true);
      const written = { kind: "written" as const, paths: [file] };
      expect(agentMemorySelectedBy(folder, written, before(folder))).toBe(true);
    });

    it("comes again with a look once its text changed", () => {
      const changed = { ...folder, contentHash: stored(2).contentHash };
      expect(agentMemorySelectedBy(changed, read, before(folder))).toBe(true);
    });

    it("comes again with a look when it names the file itself, a pattern for it, or its act", () => {
      for (const path of [file, "apps/cli/src/*.ts", "apps/**"]) {
        const exact = stored(1, { scope: { paths: ["docs/", path], actions: [] } });
        expect(agentMemorySelectedBy(exact, read, before(exact)), path).toBe(true);
      }
      const act = stored(1, { scope: { paths: [], actions: ["merge"] } });
      const merge = { kind: "action" as const, action: "merge" as const };
      expect(agentMemorySelectedBy(act, merge, before(act))).toBe(true);
    });

    it("comes again with a look at the very folder it names, whatever its scope names first", () => {
      const look = (path: string) => ({ kind: "read" as const, paths: [path] });
      const cli = stored(1, { scope: { paths: ["apps/cli/"], actions: [] } });
      for (const path of ["apps/cli", "apps/cli/"])
        expect(agentMemorySelectedBy(cli, look(path), before(cli)), path).toBe(true);
      const both = stored(1, { scope: { paths: ["apps/", file], actions: [] } });
      expect(agentMemorySelectedBy(both, read, before(both))).toBe(true);
    });

    it("comes again with a look when a review or a check taught it", () => {
      for (const subject of ["sent-back/a/b", "failed-check/0123456789abcdef"]) {
        const judged = stored(1, {
          kind: "feedback",
          subject,
          scope: folder.entry.scope,
          source: { origin: "observed", sessionDigest: null, workDigest: null, evidence: [] },
        });
        expect(agentMemorySelectedBy(judged, read, before(judged)), subject).toBe(true);
      }
    });

    it("comes with its own files alone when it holds them", () => {
      const scope = { paths: ["apps/cli/src/"], files: [file], actions: [] };
      const exact = stored(1, { scope });
      const beside = { kind: "write" as const, paths: ["apps/cli/src/b.ts"] };
      expect(agentMemorySelectedBy(exact, read, nothingGiven)).toBe(true);
      expect(agentMemorySelectedBy(exact, read, before(exact))).toBe(true);
      expect(agentMemorySelectedBy(exact, beside, nothingGiven)).toBe(false);
      const start = (path: string) =>
        selectAgentMemoryAtStart({
          entries: [exact, stored(2)],
          states: none,
          conversationId: null,
          characterLimit: 2000,
          relevantPaths: [path],
        }).selectedMemoryIds;
      expect(start(file)[0]).toBe(exact.itemId);
      expect(start("apps/cli/src/b.ts")[0]).toBe(stored(2).itemId);
    });

    it("comes after the lessons on the file itself, also when a review taught it", () => {
      const judged = stored(3, {
        kind: "feedback",
        subject: "sent-back/a/b",
        scope: folder.entry.scope,
        source: { origin: "observed", sessionDigest: null, workDigest: null, evidence: [] },
      });
      const edits = stored(4, { scope: { paths: [], actions: ["edit"] } });
      const itself = stored(2, { scope: { paths: [file], actions: [] } });
      const { selectedMemoryIds } = selectAgentMemoryForAction({
        entries: [folder, judged, edits, itself],
        states: none,
        trigger: write,
        given: nothingGiven,
        characterLimit: 2000,
        aboveCharacterLimit: 2000,
      });
      expect(selectedMemoryIds).toEqual([itself, judged, folder, edits].map((each) => each.itemId));
    });

    describe("fills the room of a call only beside the lessons on the file itself", () => {
      const long = (index: number, scope: AgentMemoryEntry["scope"]) =>
        stored(index, { scope, text: `${index} ${"x".repeat(400)}` });
      const itself = [1, 2, 3].map((index) => long(index, { paths: [file], actions: [] }));
      const above = [4, 5, 6].map((index) => long(index, folder.entry.scope));
      const select = (
        entries: readonly DeliverableAgentMemory[],
        aboveCharacterLimit: number,
        characterLimit = 3_000,
      ) => {
        const chosen = selectAgentMemoryForAction({
          entries,
          states: none,
          trigger: write,
          given: nothingGiven,
          characterLimit,
          aboveCharacterLimit,
        });
        return {
          length: chosen.text.length,
          given: chosen.loadedMemory.map(({ itemId }) => itemId),
          left: chosen.omittedMemory,
        };
      };
      const ids = (entries: readonly DeliverableAgentMemory[]) =>
        entries.map(({ itemId }) => itemId);

      it("so those pass the folder's limit and the folder's own lessons wait", () => {
        const { given, left, length } = select([...above, ...itself], 1_300);
        expect(given).toEqual(ids(itself));
        expect(length).toBeGreaterThan(1_300);
        expect(left).toEqual(
          ids(above).map((itemId) => ({ itemId, reason: "character_limit" as const })),
        );
      });

      it("and alone they stay within it", () => {
        const { given, length } = select(above, 1_300);
        expect(given).toEqual(ids(above.slice(0, 2)));
        expect(length).toBeLessThanOrEqual(1_300);
      });

      it("and a larger limit of their own never passes the call's", () => {
        const { given, length } = select(above, 3_000, 1_300);
        expect(given).toEqual(ids(above.slice(0, 2)));
        expect(length).toBeLessThanOrEqual(1_300);
      });
    });
  });

  it("gives every text of an unmerged entry, and asks its agent to write them as one (ADR-0726)", () => {
    const entry = stored(1, {
      scope: { paths: ["packages/schemas/src/"], actions: [] },
      unmerged: [
        {
          text: "Another session's text on the subject.",
          kind: "result",
          sessionDigest: null,
          recordedAt: "2026-12-01T09:00:00.000Z",
        },
      ],
    });
    const text = selectAgentMemoryForAction({
      entries: [entry],
      states: none,
      trigger: { kind: "read", paths: ["packages/schemas/src/event.ts"] },
      given: nothingGiven,
      characterLimit: 1500,
      aboveCharacterLimit: 1500,
    }).text;
    // The memory ID stays on the entry's own line, before the texts kept beside it.
    expect(text).toContain(`: Decision 1 for later work. [${entry.itemId}]\n  - also written`);
    expect(text).toContain(
      "  - also written 2026-12-01T09:00:00.000Z (result): Another session's text on the subject.",
    );
    expect(text).toContain(
      "write them as one with `lervo agent memory record --subject area/topic-1`",
    );
  });

  it("recalls on a named anchor, commit, path, or subject, and never on a matching word", () => {
    const entries = [
      stored(1, { anchors: [pr(888)] }),
      stored(2, { anchors: [{ kind: "plan_item", itemId: `pli_${"c".repeat(24)}` }] }),
      stored(3, {
        source: {
          origin: "agent_record",
          sessionDigest: null,
          workDigest: null,
          evidence: [{ kind: "commit", sha: "e30ca70551234567890abcdef1234567890abcd" }],
        },
      }),
      stored(4, { subject: "knowledge-store/schema-21" }),
      stored(5, { text: "The parser decision." }),
    ];
    const recall = (prompt: string, anchors: Anchor[] = []) =>
      selectAgentMemoryRecall({
        entries,
        states: none,
        prompt,
        promptAnchors: anchors,
        delivered: {},
        characterLimit: 1500,
      }).selectedMemoryIds;
    expect(recall("Where is PR #888?", [pr(888)])).toEqual([entries[0]!.itemId]);
    expect(recall("Close pli_cccccccc", [{ kind: "plan_item", itemId: "pli_cccccccc" }])).toEqual([
      entries[1]!.itemId,
    ]);
    expect(recall("Revert e30ca7055.")).toEqual([entries[2]!.itemId]);
    expect(recall("What about knowledge-store/schema-21?")).toEqual([entries[3]!.itemId]);
    expect(recall("Which parser decision did we make?")).toEqual([]);
    expect(
      selectAgentMemoryRecall({
        entries: Array.from({ length: 5 }, (_, index) =>
          stored(index + 10, { anchors: [pr(888)] }),
        ),
        states: none,
        prompt: "PR #888",
        promptAnchors: [pr(888)],
        delivered: {},
        characterLimit: 1500,
      }).selectedMemoryIds,
    ).toHaveLength(3);
  });

  it("hands over another agent's subject lines on what the prompt names, never their text", () => {
    const theirs = stored(7, { agentId: `agt_${"f".repeat(24)}`, anchors: [pr(888)] });
    const handoff = selectAgentMemoryHandoff({
      entries: [theirs, stored(8, { agentId: `agt_${"f".repeat(24)}` })],
      prompt: "Take over PR #888",
      promptAnchors: [pr(888)],
      delivered: {},
      characterLimit: 1500,
    });
    expect(handoff.text).toContain(
      `- decision area/topic-7 (agent agt_${"f".repeat(24)}, agent_record in no conversation)`,
    );
    expect(handoff.text).not.toContain("Decision 7");
    expect(handoff.selectedMemoryIds).toEqual([theirs.itemId]);
    expect(
      selectAgentMemoryHandoff({
        entries: [theirs],
        prompt: "Take over PR #888",
        promptAnchors: [pr(888)],
        delivered: handoff.deliveredText,
        characterLimit: 1500,
      }).selectedMemoryIds,
    ).toEqual([]);
    // From then on its text arrives as for the agent's own, saying whose it is.
    const recalled = selectAgentMemoryRecall({
      entries: [theirs],
      states: none,
      prompt: "Merge PR #888 now",
      promptAnchors: [pr(888)],
      delivered: handoff.deliveredText,
      characterLimit: 1500,
    });
    expect(recalled.text).toContain(
      `- decision area/topic-7 (handed over: agt_${"f".repeat(24)}'s): Decision 7 for later work.`,
    );
    expect(recalled.deliveredText).toEqual({ [theirs.itemId]: theirs.contentHash });
  });
});
