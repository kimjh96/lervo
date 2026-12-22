import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  agentMemoryItemId,
  serializeAgentMemoryEntry,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "../src/agent-memory-store.js";
import { KnowledgeStoreError, readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";

// ADR-0693: an agent's memory is one `agent_memory` item per agent and subject, written at 21.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const other = `agt_${"b".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });

async function project(writer: 20 | 21 | 22 = 21): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-memory-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_agent_memory01" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: writer,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: writer,
    close: async () => {},
  };
}

function entry(overrides: Partial<AgentMemoryEntry> = {}): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject: "knowledge-store/schema-21",
    kind: "commitment",
    text: "Open the schema 21 pull request and ask Orin to review it.",
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [{ kind: "pull_request", repository: "kimjh96/lervo", number: 888 }],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const result = (text: string) =>
  entry({
    kind: "result",
    text,
    closesOn: [],
    source: {
      origin: "agent_record",
      sessionDigest: null,
      workDigest: null,
      evidence: [{ kind: "commit", sha: "a".repeat(40) }],
    },
    recordedAt: "2026-12-01T11:00:00.000Z",
  });

describe("agent memory in the knowledge store (ADR-0693)", () => {
  it("merges a later entry on the same subject into one item, as a new version", async () => {
    const storage = await project();
    const first = await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    expect(first).toMatchObject({ outcome: "recorded", version: 1 });
    // A result on the subject closes the commitment: the same item, a new version.
    const second = await recordAgentMemory(storage, {
      entry: result("Opened #888 with schema 21 and its reader test."),
      checkEvidence: verified,
    });
    expect(second).toMatchObject({ outcome: "recorded", itemId: first.itemId, version: 2 });
    const ledger = readKnowledgeStore(storage);
    expect([...ledger.items.values()].filter((item) => item.kind === "agent_memory")).toHaveLength(
      1,
    );
    expect(ledger.history.get(first.itemId)?.map((change) => change.version)).toEqual([1, 2]);
    const stored = await readAgentMemory(storage, agentId);
    expect(stored.entries).toHaveLength(1);
    expect(stored.entries[0]).toMatchObject({ version: 2, entry: { kind: "result" } });
    // Every store event goes out at 21 once the writer selects it.
    const versions = storage.events
      .list({ afterSeq: 0, limit: 50 })
      .filter((event) => event.type.startsWith("knowledge."))
      .map((event) => event.schemaVersion);
    expect(new Set(versions)).toEqual(new Set([21]));
  });

  it("never lets a decision or correction silently end an open commitment", async () => {
    const storage = await project();
    await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    for (const kind of ["decision", "feedback"] as const)
      await expect(
        recordAgentMemory(storage, {
          entry: entry({ kind, closesOn: [], text: "Review needs the caller check." }),
          checkEvidence: verified,
        }),
      ).rejects.toMatchObject({ code: "agent_memory_commitment_open" });
    // A newer commitment replaces it, and its result closes it.
    await recordAgentMemory(storage, {
      entry: entry({ text: "Open it after the caller check lands." }),
      checkEvidence: verified,
    });
    await recordAgentMemory(storage, { entry: result("Opened #888."), checkEvidence: verified });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.kind).toBe("result");
  });

  it("changes nothing for a repeat, and reads only the asking agent's entries", async () => {
    const storage = await project();
    await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    const again = await recordAgentMemory(storage, {
      entry: entry({ recordedAt: "2026-12-01T12:00:00.000Z" }),
      checkEvidence: verified,
    });
    expect(again).toMatchObject({ outcome: "unchanged", version: 1 });
    await recordAgentMemory(storage, { entry: entry({ agentId: other }), checkEvidence: verified });
    expect((await readAgentMemory(storage, agentId)).entries).toHaveLength(1);
    expect((await readAgentMemory(storage, other)).entries).toHaveLength(1);
    expect(readKnowledgeStore(storage).version).toBe(2);
  });

  it("refuses a result without evidence that shows it, and writes nothing", async () => {
    const storage = await project();
    await expect(
      recordAgentMemory(storage, {
        entry: entry({ kind: "result", closesOn: [] }),
        checkEvidence: verified,
      }),
    ).rejects.toMatchObject({ code: "agent_memory_invalid" });
    await expect(
      recordAgentMemory(storage, {
        entry: result("Merged #888."),
        checkEvidence: async () => ({ verdict: "missing" }),
      }),
    ).rejects.toMatchObject({ code: "agent_memory_evidence_missing" });
    expect(readKnowledgeStore(storage).version).toBe(0);
  });

  // ADR-0700: a pull request proves nothing, and an old entry that names one is kept as it is.
  it("takes no pull request as what shows a result, and keeps an old one through a rewrite", async () => {
    const storage = await project();
    const pull = { kind: "pull_request", repository: "kimjh96/lervo", number: 888 } as const;
    const asked: string[] = [];
    const checkEvidence: AgentMemoryEvidenceCheck = async (evidence) => {
      asked.push(evidence.kind);
      return { verdict: "verified" };
    };
    const shown = (evidence: AgentMemoryEntry["source"]["evidence"], text = "Opened it.") => {
      const base = result(text);
      return { ...base, source: { ...base.source, evidence } };
    };
    await expect(
      recordAgentMemory(storage, { entry: shown([pull]), checkEvidence }),
    ).rejects.toMatchObject({ code: "agent_memory_evidence_missing" });
    expect((await readAgentMemory(storage, agentId)).entries).toEqual([]);
    // Beside a commit it is kept as text, and only the commit is checked.
    const commit = { kind: "commit", sha: "a".repeat(40) } as const;
    await recordAgentMemory(storage, { entry: shown([commit, pull]), checkEvidence });
    expect(asked).toEqual(["commit"]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.source.evidence).toEqual([
      commit,
      pull,
    ]);
    // An entry 0.80.0 recorded on a pull request alone still reads, and a rewrite keeps it.
    const old = { ...shown([pull]), subject: "old/result" };
    const bytes = serializeAgentMemoryEntry(old);
    const contentHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const itemId = agentMemoryItemId(agentId, old.subject);
    const { version } = readKnowledgeStore(storage);
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"1".repeat(24)}`,
        origin: "lervo",
        baseVersion: version,
        afterRequestIds: [],
        changes: [{ itemId, kind: "agent_memory", contentHash }],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
      now: new Date(old.recordedAt),
    });
    const rewritten = { ...old, text: "Opened and merged." };
    expect(await recordAgentMemory(storage, { entry: rewritten, checkEvidence })).toMatchObject({
      outcome: "recorded",
    });
    expect(asked).toEqual(["commit"]);
  });

  it("never records an entry whose evidence check could not finish", async () => {
    const storage = await project();
    const refused = recordAgentMemory(storage, {
      entry: result("Merged #888."),
      checkEvidence: async () => ({ verdict: "unverified", reason: "network" }),
    });
    await expect(refused).rejects.toBeInstanceOf(AgentMemoryError);
    await expect(refused).rejects.toMatchObject({
      code: "agent_memory_evidence_unverified",
      message: expect.stringContaining("network"),
    });
    expect(readKnowledgeStore(storage).version).toBe(0);
  });

  it("takes no new commitment once work records are written, and keeps the old one", async () => {
    const before = await project();
    await recordAgentMemory(before, { entry: entry(), checkEvidence: verified });
    const storage: ProjectStorage = { ...before, writableEventSchemaVersion: 22 };
    for (const refused of [
      entry({ subject: "another" }),
      entry({ text: "The same subject, promised again." }),
    ])
      await expect(
        recordAgentMemory(storage, { entry: refused, checkEvidence: verified }),
      ).rejects.toMatchObject({ code: "agent_memory_commitment_retired" });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.text).toBe(entry().text);
    // What the agent says it finished is still its word, and a memory of its own.
    expect(
      await recordAgentMemory(storage, { entry: result("Done."), checkEvidence: verified }),
    ).toMatchObject({ outcome: "recorded" });
  });

  it("writes no memory before the repository's writer selects schema 21", async () => {
    const storage = await project(20);
    await expect(
      recordAgentMemory(storage, { entry: entry(), checkEvidence: verified }),
    ).rejects.toBeInstanceOf(KnowledgeStoreError);
    expect(readKnowledgeStore(storage).version).toBe(0);
  });
});

describe("concurrent writers on one subject (ADR-0726 decision 5)", () => {
  const lesson = (text: string, session: string) =>
    entry({
      kind: "decision",
      text,
      closesOn: [],
      source: {
        origin: "agent_record",
        sessionDigest: `sha256:${session.repeat(64)}`,
        workDigest: null,
        evidence: [],
      },
    });

  it.each(["current", "written", "repeated"] as const)(
    "keeps a shared version off its paths when only the %s text holds without them",
    async (hinted) => {
      const storage = await project(22);
      const origin = { pathsFrom: "answered_turn" as const };
      const write = (text: string, session: string, marked: boolean, base?: string) =>
        recordAgentMemory(storage, {
          entry: { ...lesson(text, session), ...(marked ? origin : {}) },
          checkEvidence: verified,
          ...(base === undefined
            ? {}
            : { expectedContentHash: base, ifBaseMoved: "keep_both" as const }),
        });
      const base = await write("The base.", "0", false);
      await write("The first text.", "1", hinted === "current", base.contentHash);
      const second = await write("The second text.", "2", hinted === "written", base.contentHash);
      expect(second.unmerged).toHaveLength(1);
      const stored = async () => (await readAgentMemory(storage, agentId)).entries[0]!.entry;
      expect((await stored()).pathsFrom).toBe(hinted === "repeated" ? undefined : "answered_turn");
      // A text already kept adds no text, and what either write rests on still counts.
      await write("The first text.", "3", hinted === "repeated", base.contentHash);
      expect((await stored()).pathsFrom).toBe("answered_turn");
    },
  );

  it("keeps both texts when two sessions write one subject from the same base", async () => {
    const storage = await project(22);
    const base = await recordAgentMemory(storage, {
      entry: lesson("The text both sessions started from.", "0"),
      checkEvidence: verified,
    });
    const write = (text: string, session: string) =>
      recordAgentMemory(storage, {
        entry: lesson(text, session),
        checkEvidence: verified,
        expectedContentHash: base.contentHash,
        ifBaseMoved: "keep_both",
      });
    const first = await write("The first session's new text.", "1");
    expect(first.unmerged).toEqual([]);
    const second = await write("The second session's new text.", "2");
    expect(second.unmerged).toEqual([
      expect.objectContaining({
        text: "The first session's new text.",
        sessionDigest: `sha256:${"1".repeat(64)}`,
      }),
    ]);
    expect((await readAgentMemory(storage, agentId)).entries[0]!.contentHash).toBe(
      second.contentHash,
    );
    // The first session saw its own text only: its next write keeps the second's beside, not its own.
    const third = await recordAgentMemory(storage, {
      entry: lesson("The first session's third text.", "1"),
      checkEvidence: verified,
      expectedContentHash: first.contentHash,
      ifBaseMoved: "keep_both",
    });
    expect(third.unmerged.map(({ text }) => text)).toEqual(["The second session's new text."]);
    // The same text again is the same version; a write based on the kept version merges them.
    expect((await write("The second session's new text.", "3")).outcome).toBe("unchanged");
    const merged = await recordAgentMemory(storage, {
      entry: lesson("Both texts, written as one.", "1"),
      checkEvidence: verified,
      expectedContentHash: (await readAgentMemory(storage, agentId)).entries[0]!.contentHash,
      ifBaseMoved: "keep_both",
    });
    expect(merged.unmerged).toEqual([]);
    expect((await readAgentMemory(storage, agentId)).entries[0]!.entry.unmerged).toBeUndefined();
  });

  it("loses no write across a run of concurrent writers from one base", async () => {
    const storage = await project(22);
    const base = await recordAgentMemory(storage, {
      entry: lesson("The text every session started from.", "0"),
      checkEvidence: verified,
    });
    const texts = [1, 2, 3, 4, 5, 6].map((index) => `Session ${index} learned lesson ${index}.`);
    await Promise.all(
      texts.map((text, index) =>
        recordAgentMemory(storage, {
          entry: lesson(text, String(index + 1)),
          checkEvidence: verified,
          expectedContentHash: base.contentHash,
          ifBaseMoved: "keep_both",
        }),
      ),
    );
    const [stored] = (await readAgentMemory(storage, agentId)).entries;
    const kept = [stored!.entry.text, ...(stored!.entry.unmerged ?? []).map(({ text }) => text)];
    expect(kept.sort()).toEqual([...texts].sort());
    expect(readKnowledgeStore(storage).version).toBe(1 + texts.length);
  });

  // #1243's real run: a lesson at `work done --learned` replaced the version it was shown, and the
  // text kept beside it was lost in eight of eight cases. Only a merge replaces every text.
  it("keeps the texts kept beside when a lesson replaces only its own text", async () => {
    const storage = await project(22);
    const base = await recordAgentMemory(storage, {
      entry: lesson("The text both sessions started from.", "0"),
      checkEvidence: verified,
    });
    const write = (text: string, session: string, on: string) =>
      recordAgentMemory(storage, {
        entry: lesson(text, session),
        checkEvidence: verified,
        expectedContentHash: on,
        ifBaseMoved: "keep_both",
      });
    await write("Session one's text.", "1", base.contentHash);
    const both = await write("Session two's text.", "2", base.contentHash);
    const ownText = (text: string, session: string, on: string) =>
      recordAgentMemory(storage, {
        entry: lesson(text, session),
        checkEvidence: verified,
        expectedContentHash: on,
        ifBaseMoved: "keep_both",
        replaces: "own_text",
      });
    // Session two, shown both, writes a lesson about other work: session one's text stays beside.
    const lessonOver = await ownText("Session two's lesson on other work.", "2", both.contentHash);
    expect(lessonOver.unmerged.map(({ text }) => text)).toEqual(["Session one's text."]);
    // A lesson that repeats the kept text keeps it once, as its own.
    const repeated = await ownText("Session one's text.", "2", lessonOver.contentHash);
    expect(repeated.unmerged).toEqual([]);
    // Session three, from the version with both texts, lands after it: what it carries is kept
    // beside only while the current version keeps it, and the current text is kept beside too.
    const late = await ownText("Session three's lesson.", "3", both.contentHash);
    expect(late.unmerged.map(({ text }) => text)).toEqual(["Session one's text."]);
    const merged = await write("Every text, written as one.", "2", late.contentHash);
    expect(merged.unmerged).toEqual([]);
    const after = await ownText("Session three's next lesson.", "3", both.contentHash);
    // Session one's text was merged meanwhile: carrying it again would bring back what was merged.
    expect(after.unmerged.map(({ text }) => text)).toEqual(["Every text, written as one."]);
  });

  // Either session of the version with both texts is shown it, so either may write the next lesson.
  it("replaces only the writing session's text, whichever session wrote the version's own", async () => {
    const storage = await project(22);
    const base = await recordAgentMemory(storage, {
      entry: lesson("The text both sessions started from.", "0"),
      checkEvidence: verified,
    });
    const write = (text: string, session: string, on: string, replaces?: "own_text") =>
      recordAgentMemory(storage, {
        entry: lesson(text, session),
        checkEvidence: verified,
        expectedContentHash: on,
        ifBaseMoved: "keep_both",
        ...(replaces === undefined ? {} : { replaces }),
      });
    await write("Session one's text.", "1", base.contentHash);
    const both = await write("Session two's text.", "2", base.contentHash);
    expect(both.unmerged.map(({ text }) => text)).toEqual(["Session one's text."]);
    // Session one writes a lesson: its own text goes, and session two's, the version's own, stays.
    const fromOne = await write("Session one's lesson.", "1", both.contentHash, "own_text");
    expect(fromOne.unmerged.map(({ text }) => text)).toEqual(["Session two's text."]);
    // A session that wrote neither text replaces neither.
    const fromThree = await write("Session three's lesson.", "3", fromOne.contentHash, "own_text");
    expect(fromThree.unmerged.map(({ text }) => text).sort()).toEqual(
      ["Session one's lesson.", "Session two's text."].sort(),
    );
  });

  // The most common lesson: a new session writes over the one text it was shown, which another
  // session wrote. Kept beside, each new session's lesson would leave one more text behind.
  it("replaces a version's one text whoever wrote it", async () => {
    const storage = await project(22);
    const shown = await recordAgentMemory(storage, {
      entry: lesson("Session one's lesson.", "1"),
      checkEvidence: verified,
    });
    const next = await recordAgentMemory(storage, {
      entry: lesson("Session two's lesson.", "2"),
      checkEvidence: verified,
      expectedContentHash: shown.contentHash,
      ifBaseMoved: "keep_both",
      replaces: "own_text",
    });
    expect(next.unmerged).toEqual([]);
    const [stored] = (await readAgentMemory(storage, agentId)).entries;
    expect([stored?.entry.text, stored?.entry.unmerged ?? []]).toEqual([
      "Session two's lesson.",
      [],
    ]);
  });

  it("replaces a dormant text instead of keeping it beside, and refuses a state rewrite that moved", async () => {
    const storage = await project(22);
    const retired = await recordAgentMemory(storage, {
      entry: {
        ...lesson("A text the owner retired.", "0"),
        dormant: { reason: "retired", at: "2026-12-01T10:30:00.000Z" },
      },
      checkEvidence: verified,
    });
    const woken = await recordAgentMemory(storage, {
      entry: lesson("A new text on the subject.", "1"),
      checkEvidence: verified,
      expectedContentHash: null,
      ifBaseMoved: "keep_both",
    });
    expect(woken).toMatchObject({ outcome: "recorded", unmerged: [] });
    await expect(
      recordAgentMemory(storage, {
        entry: { ...lesson("A new text on the subject.", "1"), heldAgainstCanon: null },
        checkEvidence: verified,
        expectedContentHash: retired.contentHash,
      }),
    ).rejects.toMatchObject({ code: "agent_memory_superseded" });
  });
});

describe("who named a subject (#1381)", () => {
  const lesson = (text: string, subjectFrom?: "paths" | "agent") =>
    entry({
      subject: "apps/cli/src/work",
      kind: "decision",
      text,
      closesOn: [],
      scope: { paths: ["apps/cli/src/work/a.ts"], actions: [] },
      ...(subjectFrom === undefined ? {} : { subjectFrom }),
    });
  const current = async (storage: ProjectStorage) =>
    (await readAgentMemory(storage, agentId)).entries[0]!.entry;

  it("keeps the origin the item was created with through every later version", async () => {
    const storage = await project(22);
    const created = await recordAgentMemory(storage, {
      entry: lesson("Lervo named this subject from its paths.", "paths"),
      checkEvidence: verified,
    });
    // `lervo agent memory record` says the agent named it, and still the item keeps Lervo's.
    await recordAgentMemory(storage, {
      entry: lesson("A later text, written by naming the subject.", "agent"),
      checkEvidence: verified,
    });
    expect((await current(storage)).subjectFrom).toBe("paths");
    // A text kept beside another, from a base that moved, keeps it too.
    await recordAgentMemory(storage, {
      entry: lesson("A third text, from the first version."),
      checkEvidence: verified,
      expectedContentHash: created.contentHash,
      ifBaseMoved: "keep_both",
    });
    expect(await current(storage)).toMatchObject({
      subjectFrom: "paths",
      unmerged: [expect.objectContaining({ text: "A later text, written by naming the subject." })],
    });
  });

  it("never turns a topic the agent named into one paths can join", async () => {
    const storage = await project(22);
    await recordAgentMemory(storage, {
      entry: lesson("The agent named this topic itself.", "agent"),
      checkEvidence: verified,
    });
    const rewritten = await recordAgentMemory(storage, {
      entry: lesson("A later text that claims Lervo named the subject.", "paths"),
      checkEvidence: verified,
    });
    expect(rewritten.outcome).toBe("recorded");
    expect((await current(storage)).subjectFrom).toBe("agent");
    // The same text with only another claim is no change at all.
    expect(
      (
        await recordAgentMemory(storage, {
          entry: lesson("A later text that claims Lervo named the subject."),
          checkEvidence: verified,
        })
      ).outcome,
    ).toBe("unchanged");
  });

  it("leaves an item written before the field without one, for the backfill to judge", async () => {
    const storage = await project(22);
    await recordAgentMemory(storage, {
      entry: lesson("Written before subjectFrom; its first version decides who named it."),
      checkEvidence: verified,
    });
    // A writer that records the field says `agent` or `paths` of a later text, not of the item.
    for (const [text, claim] of [
      ["A later text by a CLI that says the agent named it.", "agent"],
      ["A later text by a CLI that says Lervo named it.", "paths"],
    ] as const) {
      await recordAgentMemory(storage, { entry: lesson(text, claim), checkEvidence: verified });
      expect("subjectFrom" in (await current(storage))).toBe(false);
    }
  });
});
