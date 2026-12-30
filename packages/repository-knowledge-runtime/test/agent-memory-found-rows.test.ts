import { chmodSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryItemId,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { WORD_TEXTS_LIMIT } from "../src/agent-memory-found-rows.js";
import { readAgentMemoryItems } from "../src/agent-memory-read.js";
import { RECALL_REPLACED_LIMIT, recallAgentMemory } from "../src/agent-memory-recall.js";
import { readAgentMemoryRowsNote } from "../src/agent-memory-rows-database.js";
import { readKnowledgeStoreHead } from "../src/agent-memory-rows.js";
import { agentMemoryWords } from "../src/agent-memory-words.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const agentId = `agt_${"a".repeat(24)}`;
const other = `agt_${"b".repeat(24)}`;
const conversations = [`wsp_${"c".repeat(24)}`, `wsp_${"d".repeat(24)}`];

/** The first event schema version that writes an agent's memory to a store. */
const WRITES_AGENT_MEMORY = 21;
/** For a test that writes more texts than one recall looks through. */
const MANY_TEXTS_TIMEOUT_MS = 120_000;
/** Few enough changes that one version may hold them. */
const VERSION_ITEMS = 200;

type Store = KnowledgeStoreStorage & { directory: string };

/** A store kept in a directory of its own, as the host store is. */
async function store(): Promise<Store> {
  const temporary = async (name: string) => {
    const path = await mkdtemp(resolve(tmpdir(), name));
    cleanups.push(() => rm(path, { recursive: true, force: true }));
    return path;
  };
  const root = await temporary("lervo-memory-found-");
  const directory = await temporary("lervo-memory-found-store-");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_found01" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: WRITES_AGENT_MEMORY,
  });
  cleanups.push(() => events.close());
  return {
    manifest,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: WRITES_AGENT_MEMORY,
    directory,
    close: async () => {},
  };
}

function entry(
  subject: string,
  text: string,
  of: Partial<AgentMemoryEntry> = {},
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: conversations[0]!,
    subject,
    kind: "decision",
    text,
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...of,
  };
}

const itemIdOf = (of: AgentMemoryEntry) => agentMemoryItemId(of.agentId, of.subject);

/** Publishes one version that gives each entry its text, and takes `removed` away. */
async function publish(
  storage: Store,
  entries: readonly AgentMemoryEntry[],
  removed: readonly AgentMemoryEntry[] = [],
  idOf = itemIdOf,
) {
  const contents = new Map<string, Uint8Array>();
  const kind = "agent_memory" as const;
  const changes = [
    ...entries.map((of) => {
      const bytes = serializeAgentMemoryEntry(of);
      contents.set(sha256(bytes), bytes);
      return { itemId: idOf(of), kind, contentHash: sha256(bytes) };
    }),
    ...removed.map((of) => ({ itemId: itemIdOf(of), kind, contentHash: null })),
  ];
  const baseVersion = readKnowledgeStore(storage).version;
  const requestId = `kwr_${sha256(`write ${baseVersion}`).slice(7, 31)}`;
  const decision = await writeKnowledge(storage, {
    request: { requestId, origin: "lervo", baseVersion, afterRequestIds: [], changes },
    contents,
    writer: "local",
  });
  expect(decision.outcome).toBe("publish");
}

/** Publishes the entries over as many versions as they need. */
async function publishMany(storage: Store, entries: readonly AgentMemoryEntry[]) {
  for (let at = 0; at < entries.length; at += VERSION_ITEMS)
    await publish(storage, entries.slice(at, at + VERSION_ITEMS));
}

/** The file of the kept rows. */
function rowsFile(directory: string): string {
  const kept = readdirSync(directory, { recursive: true, encoding: "utf8" });
  return join(
    directory,
    kept.find((path) => /rows-\d+\.sqlite$/u.test(path))!,
  );
}

/** Runs `sql` on the kept rows, as another process would. */
function inRows(directory: string, sql: string) {
  const database = new DatabaseSync(rowsFile(directory));
  try {
    return database.prepare(sql).all();
  } finally {
    database.close();
  }
}

/** What the index says, whatever numbers it gave its words and texts. */
const index = (storage: Store) => [
  inRows(
    storage.directory,
    `SELECT words.agent, hex(words.word) AS word, hex(next) AS next, count, newest_version,
       found.version, content_hash, item_id, conversation, next_version
     FROM words LEFT JOIN found ON found.word = words.number
       LEFT JOIN texts ON texts.number = found.text
     ORDER BY words.agent, words.word, found.version, content_hash`,
  ),
  inRows(storage.directory, "SELECT count(*) AS texts FROM texts"),
  inRows(storage.directory, "SELECT * FROM versions ORDER BY version, item_id"),
];

/** A recall, and how many texts it opened. */
async function recall(
  storage: Store,
  query: string,
  limit = 5,
  conversationId?: string,
  agent = agentId,
) {
  const get = vi.spyOn(storage.artifacts, "get");
  try {
    const asked = { agentId: agent, query, conversationId: conversationId ?? null, limit };
    const { results, ...missed } = await recallAgentMemory(storage, asked);
    expect(results.map((item) => [item.itemId, item.contentHash])).toEqual(
      results.map(({ entry: of }) => [itemIdOf(of), sha256(serializeAgentMemoryEntry(of))]),
    );
    return {
      found: results.map(({ entry: { text }, version, current, score }) => ({
        text,
        version,
        current,
        score,
      })),
      missed,
      opened: get.mock.calls.length,
    };
  } finally {
    get.mockRestore();
  }
}
const nothingMissed = { unreadable: 0, unowned: 0, unsearched: 0 };

const lessons = Array.from({ length: 40 }, (_, count) =>
  entry(`lesson/${count}`, `Fold the ledger, take ${count}${count % 10 === 0 ? " slowly" : ""}.`),
);

async function searched() {
  const storage = await store();
  await publish(storage, [...lessons, entry("their/one", "Fold it.", { agentId: other })]);
  const first = await recall(storage, "slowly ledger", 3);
  return { storage, first };
}

it("opens every text once, and then only those it returns", async () => {
  const { storage, first } = await searched();
  expect(first.found.map(({ score }) => score)).toEqual([2, 2, 2]);
  expect(first.missed).toEqual(nothingMissed);
  expect(first.opened).toBeGreaterThanOrEqual(lessons.length);
  expect(await recall(storage, "slowly ledger", 3)).toEqual({ ...first, opened: 3 });
  expect(await recall(storage, "unheard")).toEqual({
    found: [],
    missed: nothingMissed,
    opened: 0,
  });
  // A new text is opened to learn its words, and the older ones are not.
  await publish(storage, [entry("lesson/new", "Fold it slowly.")]);
  expect(await recall(storage, "slowly", 1)).toMatchObject({
    found: [{ text: "Fold it slowly.", current: true }],
    opened: 2,
  });
});

it("adds rows for a new text's own words, however many texts hold them", async () => {
  const { storage } = await searched();
  const kept = () =>
    new Set(inRows(storage.directory, "SELECT * FROM found").map((row) => JSON.stringify(row)));
  const before = kept();
  await publish(storage, [entry("lesson/new", "Fold the ledger.")]);
  await recall(storage, "ledger");
  // lesson/new, lesson, new, fold, the, ledger: the newest text of each, so no row before changes.
  expect([...before].filter((row) => !kept().has(row))).toEqual([]);
  expect(kept().size).toBe(before.size + 6);
});

/** Makes the text of `lost` one that cannot be read. */
function loseText(storage: Store, lost: AgentMemoryEntry) {
  const hash = sha256(serializeAgentMemoryEntry(lost)).slice(7);
  const get = storage.artifacts.get.bind(storage.artifacts);
  storage.artifacts.get = async (...asked) => {
    if (JSON.stringify(asked).includes(hash)) throw new Error("gone");
    return get(...asked);
  };
}

/** What a search of every text of the agent answers, the newest version of each text once. */
function searchedWhole(
  storage: Store,
  texts: ReadonlyMap<string, AgentMemoryEntry>,
  query: string,
  limit: number,
  conversationId: string | undefined,
) {
  const ledger = readKnowledgeStore(storage);
  const best = new Map<
    string,
    { text: string; version: number; current: boolean; score: number }
  >();
  for (const [itemId, history] of ledger.history)
    for (const { version, contentHash } of history) {
      const of = contentHash === null ? undefined : texts.get(contentHash);
      if (of === undefined || of.agentId !== agentId) continue;
      if (conversationId !== undefined && of.workspaceId !== conversationId) continue;
      const whole = agentMemoryWords(`${of.subject} ${of.text}`);
      const known = new Set([...whole, ...whole.flatMap((word) => word.split(/[_/.-]+/u))]);
      const score = agentMemoryWords(query).filter((word) => known.has(word)).length;
      if (score === 0 || (best.get(contentHash!)?.version ?? 0) > version) continue;
      const current = ledger.items.get(itemId)?.contentHash === contentHash;
      best.set(contentHash!, { text: of.text, version, current, score });
    }
  return [...best.values()]
    .sort((left, right) => right.score - left.score || right.version - left.version)
    .slice(0, limit);
}

it("answers as a search of every text does, after each kind of change", async () => {
  const storage = await store();
  const texts = new Map<string, AgentMemoryEntry>();
  let state = 7;
  const pick = <T>(from: readonly T[]): T => {
    state = (state * 48_271) % 2_147_483_647;
    return from[state % from.length]!;
  };
  const words = ["fold", "ledger", "apps/cli", "rows.ts", "규칙", "교훈을", "once", "slowly"];
  const say = () => `${pick(words)} ${pick(words)} ${pick(words)}.`;
  let compared = 0;
  await recall(storage, "fold");
  const file = statSync(rowsFile(storage.directory)).ino;
  for (let round = 0; round < 80; round += 1) {
    // Few enough texts that one comes back, so one text has several versions.
    const of = entry(
      pick(["a/one", "a/two", "b/three", "b/four"]),
      pick([say(), "fold once.", "ledger slowly."]),
      { agentId: pick([agentId, agentId, other]), workspaceId: pick(conversations) },
    );
    const itemId = agentMemoryItemId(of.agentId, of.subject);
    const contentHash = sha256(serializeAgentMemoryEntry(of));
    const now = readKnowledgeStore(storage).items.get(itemId);
    if (now !== undefined && (now.contentHash === contentHash || pick([0, 0, 0, 1]) === 1))
      await publish(storage, [], [of]);
    else {
      texts.set(contentHash, of);
      await publish(storage, [of]);
    }
    if (pick([0, 1]) === 0) continue;
    const query = pick([say(), pick(words), "apps cli", "rows a"]);
    const limit = pick([1, 2, 5]);
    const conversation = pick([undefined, undefined, ...conversations]);
    const { found, missed } = await recall(storage, query, limit, conversation);
    const whole = searchedWhole(storage, texts, query, limit, conversation);
    expect(found, `round ${round}: ${query}`).toEqual(whole);
    expect(missed).toEqual(nothingMissed);
    compared += found.length;
  }
  expect(compared).toBeGreaterThan(50);
  // No change left rows that the next read took for damaged and made again.
  expect(statSync(rowsFile(storage.directory)).ino).toBe(file);
  // Added on change by change, the index is the one that is made at once.
  await recall(storage, "fold");
  const added = index(storage);
  inRows(storage.directory, "DELETE FROM head");
  await recall(storage, "fold");
  expect(index(storage)).toEqual(added);
});

const middle = (of: string) => `(SELECT ${of} FROM found ORDER BY ${of} LIMIT 1 OFFSET 20)`;
const damage = [
  ["a text of a word", `DELETE FROM found WHERE text = ${middle("text")}`],
  ["the newest text of the words", "DELETE FROM found WHERE text = (SELECT MAX(text) FROM found)"],
  ["the oldest text of the words", "DELETE FROM found WHERE next_version = 0"],
  ["every text of the words", "DELETE FROM found"],
  ["every word", "DELETE FROM words"],
  ["every word but the first row", "DELETE FROM words WHERE length(word) > 0"],
  ["the whole index", "DELETE FROM found; DELETE FROM words; DELETE FROM texts"],
  ["the texts", "DELETE FROM texts"],
  ["a word's newest text", "UPDATE words SET newest_text = newest_text - 1"],
  ["a word's count", "UPDATE words SET count = 0"],
  ["a word's next", "UPDATE words SET next = word WHERE length(word) > 0"],
  ["the next text of a word", "UPDATE found SET next_text = next_text + 1"],
  ["a text's version", "UPDATE texts SET version = version + 1"],
  ["a text's item", "UPDATE texts SET item_id = 'memory_0'"],
  ["a text's hash", "UPDATE texts SET content_hash = 'sha256:' || number"],
  ["a text's conversation", "UPDATE texts SET conversation = NULL"],
  ["a version's text", "UPDATE versions SET content_hash = 'sha256:0'"],
  ["a version's agent", `UPDATE versions SET owner = '${other}'`],
  ["every version", "DELETE FROM versions"],
  ["what was looked at", "UPDATE versions SET searched = 0"],
] as const;

it.each(damage)("answers the same after losing %s", async (_name, sql) => {
  const { storage, first: answer } = await searched();
  const before = index(storage);
  for (const statement of sql.split("; ")) inRows(storage.directory, statement);
  const again = await recall(storage, "slowly ledger", 3);
  expect({ ...again, opened: 0 }).toEqual({ ...answer, opened: 0 });
  // The rows were made again and serve the next recall.
  expect(index(storage)).toEqual(before);
  expect((await recall(storage, "slowly ledger", 3)).opened).toBe(3);
});

it.each(damage)("answers the same after losing %s and then gaining a text", async (_name, sql) => {
  const { storage, first: answer } = await searched();
  for (const statement of sql.split("; ")) inRows(storage.directory, statement);
  await publish(storage, [entry("zebra", "Zebra.")]);
  // The new text is added before anything is searched, and must not hide what is lost.
  expect((await recall(storage, "zebra")).found).toMatchObject([{ text: "Zebra." }]);
  const again = await recall(storage, "slowly ledger", 3);
  expect({ ...again, opened: 0 }).toEqual({ ...answer, opened: 0 });
});

it("answers the same after losing any one word and then gaining a text", async () => {
  const words = ["fold", "ledger", "once", "slowly", "lesson"];
  const few = [0, 1, 2, 3].map((count) =>
    entry(`lesson/${count}`, `Fold ledger ${count % 2 === 0 ? "slowly" : "once"}.`),
  );
  for (let row = 1, rows = 1; row <= rows; row += 1) {
    const storage = await store();
    await publish(storage, few);
    const answers = async () => {
      const said = [];
      for (const word of words) said.push((await recall(storage, word)).found);
      return said;
    };
    const before = await answers();
    rows = inRows(storage.directory, "SELECT number FROM words").length;
    inRows(storage.directory, `DELETE FROM words WHERE number = ${row}`);
    await publish(storage, [entry("zebra", "Zebra.")]);
    expect(await answers(), `row ${row} of ${rows}`).toEqual(before);
  }
});

it("does not take a new text for searched because its row says so", async () => {
  const { storage } = await searched();
  await publish(storage, [entry("lesson/new", "Fold it slowly.")]);
  readKnowledgeStoreHead(storage);
  inRows(storage.directory, "UPDATE versions SET searched = 1");
  expect((await recall(storage, "slowly", 1)).found).toMatchObject([{ text: "Fold it slowly." }]);
});

it("skips a found text it cannot read, counts it, and fills its place", async () => {
  const { storage, first: answer } = await searched();
  const lost = lessons.find(({ text }) => text === answer.found[0]!.text)!;
  loseText(storage, lost);
  const { results, ...missed } = await recallAgentMemory(storage, {
    agentId,
    query: "slowly ledger",
    conversationId: null,
    limit: 3,
  });
  expect(missed).toEqual({ ...nothingMissed, unreadable: 1 });
  const slow = lessons.filter(({ text }) => text.includes("slowly")).map(({ text }) => text);
  expect(results.map((item) => item.entry.text).sort()).toEqual(
    slow.filter((text) => text !== lost.text).sort(),
  );
});

it(
  "goes on with the replaced texts past its limit at the next recall",
  async () => {
    const storage = await store();
    const subjects = Array.from(
      { length: RECALL_REPLACED_LIMIT / 2 + 1 },
      (_, count) => `l/${count}`,
    );
    const back = entry("l/back", "Came back.");
    await publish(storage, [back]);
    for (const take of ["one", "two", "three"])
      await publishMany(
        storage,
        subjects.map((subject) => entry(subject, `Take ${take} of the ledger.`)),
      );
    for (const of of [entry("l/back", "Went."), back, entry("l/back", "Went again.")])
      await publish(storage, [of]);
    const version = readKnowledgeStore(storage).version - 1;
    // Their item's text in effect cannot be read, and its older one says whose both are.
    const theirs = ["Theirs.", "Theirs now."].map((text) => entry("o", text, { agentId: other }));
    for (const of of theirs) await publish(storage, [of]);
    loseText(storage, theirs[1]!);
    const cameBack = { text: back.text, version };
    expect((await recall(storage, "one", 1)).missed).toEqual({ ...nothingMissed, unsearched: 6 });
    const next = await recall(storage, "one", RECALL_REPLACED_LIMIT);
    expect(next.missed).toEqual(nothingMissed);
    expect(next.found).toHaveLength(subjects.length);
    expect(next.opened).toBeLessThanOrEqual(subjects.length + 6);
    // The older version of a text that came back is looked at last, and does not take its place.
    expect((await recall(storage, "came")).found).toMatchObject([cameBack]);
  },
  MANY_TEXTS_TIMEOUT_MS,
);

it(
  "begins from a common word's newest texts and says when an older one could be missed",
  async () => {
    const storage = await store();
    const old = [
      entry("old/both", "Fold the ledger rarely."),
      entry("old/one", "Fold the ledger."),
    ];
    await publish(storage, old);
    await publishMany(
      storage,
      Array.from({ length: WORD_TEXTS_LIMIT }, (_, count) => entry(`n/${count}`, "Fold it.")),
    );
    await publish(storage, [entry("new/one", "Fold the ledger once.")]);
    await recall(storage, "warm");
    // `fold` is in 1,027 texts. An old text that the other word leads to counts it all the same.
    const both = await recall(storage, "fold ledger", 3);
    expect(both.found[0]).toMatchObject({ text: "Fold the ledger once.", score: 2 });
    expect(
      both.found
        .slice(1)
        .map(({ text, score }) => `${text} ${score}`)
        .sort(),
    ).toEqual(["Fold the ledger rarely. 2", "Fold the ledger. 2"]);
    expect(both.missed).toEqual(nothingMissed);
    // The newest are found whatever was passed over.
    expect((await recall(storage, "fold", 5)).missed).toEqual(nothingMissed);
    // One more than there are of both words could be any text with the common one.
    const more = await recall(storage, "fold rarely", WORD_TEXTS_LIMIT + 5);
    expect(more.found).toHaveLength(WORD_TEXTS_LIMIT + 1);
    expect(more.missed).toEqual({ ...nothingMissed, unsearched: 3 });
    // One was, as the last of as many as were read is of a version that gave the one passed over too.
    const whole = await recall(storage, "fold rarely", WORD_TEXTS_LIMIT + 1);
    expect(whole.found).toEqual(more.found);
    expect(whole.missed).toEqual(more.missed);
    // So could a text of a conversation that none of the newest is of.
    expect((await recall(storage, "fold", 1, conversations[1])).missed.unsearched).toBe(3);
    // A row that is lost past the newest ones shows when another word leads to its text. `fold` is
    // the word that every text holds.
    const { found } = await recall(storage, "fold rarely", 1);
    expect(found).toMatchObject([{ text: "Fold the ledger rarely.", score: 2 }]);
    const fold = "(SELECT word FROM found GROUP BY word ORDER BY count(*) DESC LIMIT 1)";
    inRows(storage.directory, `DELETE FROM found WHERE version = 1 AND word = ${fold}`);
    expect((await recall(storage, "fold rarely", 1)).found).toEqual(found);
  },
  MANY_TEXTS_TIMEOUT_MS,
);

it("finds a text in effect before another of its version that is not, also past the last", async () => {
  const storage = await store();
  const [gone, stays] = [entry("a/gone", "Fold it."), entry("b/stays", "Fold it too.")];
  await publish(storage, [gone, stays]);
  await publish(storage, [], [gone]);
  expect((await recall(storage, "fold", 1)).found).toMatchObject([
    { text: "Fold it too.", current: true },
  ]);
});

it("leaves another agent's new texts for that agent's own recall to look at", async () => {
  const { storage } = await searched();
  const theirs = await recall(storage, "fold", 5, undefined, other);
  expect(theirs.found).toMatchObject([{ text: "Fold it.", current: true }]);
});

it("finds no text of an item that its ID has proved another agent's since", async () => {
  const storage = await store();
  const theirs = entry("their/one", "Fold it.", { agentId: other });
  const underTheirs = () => itemIdOf(theirs);
  const file = () => statSync(rowsFile(storage.directory)).ino;
  // A text of this agent under an ID that only the other agent's entry could have.
  const mine = entry("mine/one", "Fold it as I do.");
  await publish(storage, [mine], [], underTheirs);
  const asked = { agentId, query: "fold", conversationId: null, limit: 5 };
  const { results } = await recallAgentMemory(storage, asked);
  expect(results.map((item) => item.entry)).toEqual([mine]);
  const before = file();
  await publish(storage, [theirs]);
  expect((await recall(storage, "fold")).found).toEqual([]);
  // That is no damage, so the rows are not made again.
  expect(file()).toBe(before);
  expect((await recall(storage, "fold", 5, undefined, other)).found).toMatchObject([
    { text: "Fold it." },
  ]);
});

it("reads the current entries of the agent's named items alone", async () => {
  const { storage } = await searched();
  const [kept, gone] = lessons as [AgentMemoryEntry, AgentMemoryEntry];
  const theirs = entry("their/one", "Fold it.", { agentId: other });
  await publish(storage, [], [gone]);
  const get = vi.spyOn(storage.artifacts, "get");
  const items = await readAgentMemoryItems(storage, agentId, [kept, gone, theirs].map(itemIdOf));
  expect(items.map((item) => item.entry)).toEqual([kept]);
  expect(get).toHaveBeenCalledTimes(2);
  get.mockRestore();
});

it("answers the same when the rows cannot be kept", async () => {
  const { storage, first: answer } = await searched();
  await rm(join(storage.directory, "agent-memory"), { recursive: true });
  chmodSync(storage.directory, 0o500);
  try {
    const again = await recall({ ...storage }, "slowly ledger", 3);
    expect({ ...again, opened: 0 }).toEqual({ ...answer, opened: 0 });
  } finally {
    chmodSync(storage.directory, 0o700);
  }
});

/** Runs `then` before the `count`th text from now is read. */
function beforeText(storage: Store, count: number, then: () => unknown) {
  const get = storage.artifacts.get.bind(storage.artifacts);
  let left = count;
  const spy = vi.spyOn(storage.artifacts, "get").mockImplementation(async (...asked) => {
    left -= 1;
    if (left === 0) await then();
    return get(...asked);
  });
  cleanups.push(() => spy.mockRestore());
}

/** Holds the write lock of the kept rows, as another process that writes them does. */
function holdRows(directory: string) {
  const database = new DatabaseSync(rowsFile(directory));
  database.exec("BEGIN IMMEDIATE");
  let held = true;
  const release = () => {
    if (held) database.close();
    held = false;
  };
  cleanups.push(release);
  return release;
}

/** Texts in effect and replaced ones, in rows that no recall of their agent looked at. */
async function unsearched() {
  const storage = await store();
  await publish(storage, lessons);
  await publish(storage, [entry("lesson/1", "Fold it slowly.")]);
  await recall(storage, "fold", 5, undefined, other);
  return storage;
}
const ask = (storage: Store, query: string, limit: number) =>
  recallAgentMemory(storage, { agentId, query, conversationId: null, limit });

it.each([
  ["before it begins", 0],
  ["before it keeps the texts in effect", 1],
  ["before it keeps the replaced ones", lessons.length + 1],
])("answers whole when another process locks the rows %s", async (_when, text) => {
  const storage = await unsearched();
  let release = () => {};
  const hold = () => {
    release = holdRows(storage.directory);
  };
  if (text === 0) hold();
  else beforeText(storage, text, hold);
  const locked = await ask(storage, "fold ledger", lessons.length + 1);
  expect(readAgentMemoryRowsNote(storage.directory)).toMatchObject({ reason: "busy" });
  release();
  // The file did not get the texts, so the next recall looks at them itself.
  const free = await ask({ ...storage }, "fold ledger", lessons.length + 1);
  expect(locked).toEqual(free);
  expect(locked).toMatchObject(nothingMissed);
  expect(locked.results).toHaveLength(lessons.length + 1);
});

it("answers whole when the rows are locked while it looks at a text that came meanwhile", async () => {
  const storage = await unsearched();
  const late = entry("lesson/late", "Fold the ledger at last.");
  beforeText(storage, 1, async () => {
    await publish(storage, [late]);
    beforeText(storage, lessons.length + 2, () => holdRows(storage.directory));
  });
  const { results, ...missed } = await ask(storage, "fold ledger", lessons.length + 2);
  expect(missed).toEqual(nothingMissed);
  expect(results[0]?.entry).toEqual(late);
  expect(results).toHaveLength(lessons.length + 2);
  expect(readAgentMemoryRowsNote(storage.directory)).toMatchObject({ reason: "busy" });
});

it("puts a text in effect first among those of its version, whatever their items' IDs", async () => {
  const storage = await store();
  const pair = [entry("a/one", "Fold it."), entry("b/two", "Fold it too.")];
  const [gone, stays] = pair.sort((left, right) => (itemIdOf(left) < itemIdOf(right) ? -1 : 1)) as [
    AgentMemoryEntry,
    AgentMemoryEntry,
  ];
  await publish(storage, [gone, stays]);
  await publish(storage, [], [gone]);
  expect((await recall(storage, "fold")).found.map(({ text }) => text)).toEqual([
    stays.text,
    gone.text,
  ]);
});

it("does not claim an unreadable text of an item whose newest text is another agent's", async () => {
  const storage = await store();
  // A risen lesson's ID names no agent, so its texts may be of several.
  const risen = () => `memory_${"f".repeat(24)}`;
  const lost = entry("risen/one", "Fold it once.");
  await publish(storage, [lost], [], risen);
  await publish(storage, [entry("risen/one", "Fold it twice.")], [], risen);
  await publish(storage, [entry("risen/one", "Fold it.", { agentId: other })], [], risen);
  loseText(storage, lost);
  const { results, ...missed } = await ask(storage, "fold", 5);
  expect(results.map((item) => item.entry.text)).toEqual(["Fold it twice."]);
  expect(missed).toEqual(nothingMissed);
});

it("looks at a text that came meanwhile beside another agent's that it could not read", async () => {
  const storage = await store();
  const theirs = ["Theirs.", "Theirs now."].map((text) => entry("o", text, { agentId: other }));
  for (const of of [entry("mine", "Fold it."), ...theirs]) await publish(storage, [of]);
  loseText(storage, theirs[1]!);
  // The third text it opens is their older one, which says that the unread one is theirs.
  beforeText(storage, 3, () => publish(storage, [entry("late", "Fold it rarely.")]));
  const { results, ...missed } = await ask(storage, "rarely", 5);
  expect(results.map((item) => item.entry.text)).toEqual(["Fold it rarely."]);
  expect(missed).toEqual(nothingMissed);
});
