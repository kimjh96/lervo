import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { afterEach, expect, it, vi } from "vitest";

import { acknowledgeKnowledge } from "../src/knowledge-acknowledgement.js";
import { readKnowledgeStoreFoldNote } from "../src/knowledge-store-fold-file.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A store with `opens` handles, as separate processes each open one. */
async function store(opens: number): Promise<KnowledgeStoreStorage[]> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-fold-file-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_fold_file_0001" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const handles: KnowledgeStoreStorage[] = [];
  for (let open = 0; open < opens; open += 1) {
    const events = await SQLiteEventStore.open({
      path: paths.eventDatabase,
      projectId: manifest.projectId,
      writableEventSchemaVersion: 21,
    });
    opened.push(events);
    handles.push({
      manifest,
      events,
      artifacts: await FileSystemCas.open(paths.cas),
      writableEventSchemaVersion: 21,
      close: async () => {},
    });
  }
  return handles;
}

/** The folds kept beside a store: `ledger/fold-<code>.json`, one for each code that kept one. */
function keptFolds(storeDirectory: string): string[] {
  const folder = resolve(storeDirectory, "ledger");
  return existsSync(folder) ? readdirSync(folder).map((name) => resolve(folder, name)) : [];
}

/** The one fold kept beside a store that one code read. */
function keptFoldPath(storeDirectory: string): string {
  const paths = keptFolds(storeDirectory);
  expect(paths).toEqual([expect.stringMatching(/\/ledger\/fold-[0-9a-f]{64}\.json$/u)]);
  return paths[0]!;
}

/** A directory the store's files are kept in, as the host store keeps them beside its events. */
async function directory(): Promise<string> {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-fold-file-store-"));
  roots.push(path);
  return path;
}

/** `storage` with a count of the ledger rows its reads list. */
function counted(storage: KnowledgeStoreStorage): {
  storage: KnowledgeStoreStorage;
  rows: () => number;
} {
  let rows = 0;
  const events = new Proxy(storage.events, {
    get(target, property) {
      if (property === "list")
        return (query: Parameters<typeof target.list>[0]) => {
          const page = target.list(query);
          rows += page.length;
          return page;
        };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  return { storage: { ...storage, events }, rows: () => rows };
}

const acknowledge = (storage: KnowledgeStoreStorage, session: number) =>
  acknowledgeKnowledge(storage, {
    sessionDigest: `sha256:${session.toString(16).padStart(64, "0")}`,
    agentId: `agt_${"a".repeat(24)}`,
    version: 0,
    appliedRuleIds: [],
    checkoutRuleSetDigest: `sha256:${"c".repeat(64)}`,
    checkoutRules: [],
    now: new Date("2026-12-09T10:00:00.000Z"),
  });

/** The store's ledger as a new process reads it: with no fold kept in memory from an earlier read. */
async function readInNewProcess(storage: KnowledgeStoreStorage) {
  vi.resetModules();
  const { readKnowledgeStore } = await import("../src/knowledge-store.js");
  const { storage: read, rows } = counted(storage);
  return { ledger: readKnowledgeStore(read), rows: rows() };
}

/** The ledger folded from the store's first event, by a handle no fold was ever kept for. */
async function foldedFromStart(storage: KnowledgeStoreStorage) {
  const { directory: _, ...unkept } = storage;
  return (await readInNewProcess(unkept)).ledger;
}

// Each Git-hook gate is a new process. It folded the store's whole ledger from its first event,
// which on the owner's store was a quarter of the gate's time and pushed it past its watchdog
// under load (pli_6867c925). A read now keeps its fold beside the store, and a new process folds on
// from it: it lists the event the kept fold ends at and what came after, not the store's history.
it("folds a new process on from the fold kept beside the store, to the ledger a fresh fold reads", async () => {
  const [writer, reader] = await store(2);
  const kept = { ...writer!, directory: await directory() };
  for (let session = 1; session <= 300; session += 1) await acknowledge(kept, session);
  expect(keptFolds(kept.directory)).toHaveLength(1);

  const read = await readInNewProcess({ ...reader!, directory: kept.directory });
  // The fold is replaced once a read folds 256 past it, so at most that many and the one it ends
  // at are listed; 300 events from the start would list all of them.
  expect(read.rows).toBeLessThanOrEqual(257);
  expect(read.rows).toBeLessThan(300);
  expect(read.ledger.acknowledgements.size).toBe(300);
  expect(read.ledger).toEqual(await foldedFromStart(reader!));
});

it("keeps no fold for a store with fewer ledger events than one replacement covers", async () => {
  const [writer] = await store(1);
  const kept = { ...writer!, directory: await directory() };
  for (let session = 1; session <= 20; session += 1) await acknowledge(kept, session);
  expect(keptFolds(kept.directory)).toEqual([]);
});

/** A store with a fold kept beside it and its ledger events' count. */
async function keptStore(): Promise<{ storage: KnowledgeStoreStorage; directory: string }> {
  const [writer, reader] = await store(2);
  const storeDirectory = await directory();
  for (let session = 1; session <= 300; session += 1)
    await acknowledge({ ...writer!, directory: storeDirectory }, session);
  return { storage: reader!, directory: storeDirectory };
}

// A fold is reused only by the code that made it: an install of another release may fold events
// differently, so a fold its code did not make is folded again from the store's first event.
it("folds from the start when the fold under this code's name was made by other code", async () => {
  const { storage, directory: storeDirectory } = await keptStore();
  const path = keptFoldPath(storeDirectory);
  const file = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...file, code: `sha256:${"0".repeat(64)}` }));
  const read = await readInNewProcess({ ...storage, directory: storeDirectory });
  expect(read.rows).toBeGreaterThanOrEqual(300);
  expect(read.ledger).toEqual(await foldedFromStart(storage));
});

/** Runs `act` with the fold module pointed at `foldModule`, a file of the test's own. */
async function asCodeOf<T>(foldModule: string, act: () => Promise<T>): Promise<T> {
  vi.doMock("@lervo/repository-knowledge", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@lervo/repository-knowledge")>()),
    KNOWLEDGE_STORE_FOLD_MODULES: [pathToFileURL(foldModule).href],
  }));
  try {
    return await act();
  } finally {
    vi.doUnmock("@lervo/repository-knowledge");
  }
}

// The code identity is the stat of each fold module, so a rebuild of one, even in place, changes it.
it("folds from the start once a fold module the kept fold's code came from is rebuilt", async () => {
  const [writer, reader] = await store(2);
  for (let session = 1; session <= 300; session += 1) await acknowledge(writer!, session);
  const kept = { ...reader!, directory: await directory() };
  const foldModule = resolve(await directory(), "fold-module.js");
  writeFileSync(foldModule, "export {};\n");
  await asCodeOf(foldModule, async () => {
    await readInNewProcess(kept);
    expect(keptFolds(kept.directory)).toHaveLength(1);
    // The same code folds on from its own fold.
    expect((await readInNewProcess(kept)).rows).toBeLessThan(300);

    writeFileSync(foldModule, "export const rebuilt = true;\n");
    const rebuilt = await readInNewProcess(kept);
    expect(rebuilt.rows).toBeGreaterThanOrEqual(300);
    expect(rebuilt.ledger).toEqual(await foldedFromStart(reader!));
  });
});

/** A store of 300 ledger events, read by new processes of the bundles `names`. */
async function readByBundles(names: readonly string[]) {
  const [writer, reader] = await store(2);
  for (let session = 1; session <= 300; session += 1) await acknowledge(writer!, session);
  const kept = { ...reader!, directory: await directory() };
  const bundles = await directory();
  for (const name of names) writeFileSync(resolve(bundles, name), `export const n = "${name}";\n`);
  return {
    ledger: resolve(kept.directory, "ledger"),
    /** The rows a new process of the bundle `name` lists to read the ledger. */
    rowsOf: (name: string) =>
      asCodeOf(resolve(bundles, name), async () => (await readInNewProcess(kept)).rows),
  };
}

// The CLI, the Git-hook gate, and the terminal hook runtime are bundles of one release with an
// identity each. With one shared file, each folded the whole store again after another had kept
// its fold, and the gate's document check had no time left (pli_a46381fb).
it("lets the bundles of one release fold on from a fold each, whichever kept last", async () => {
  const names = ["cli.js", "gate.js", "hook.js"];
  const { ledger, rowsOf } = await readByBundles(names);
  for (const name of names) expect(await rowsOf(name)).toBeGreaterThanOrEqual(300);
  expect(readdirSync(ledger)).toHaveLength(3);
  for (const name of [...names, ...names]) expect(await rowsOf(name)).toBeLessThan(300);
});

/** Runs `act` as code built with the fold rules `rules`, as the build names them to a bundle. */
async function builtWithRules<T>(rules: string, act: () => Promise<T>): Promise<T> {
  vi.stubGlobal("__LERVO_KNOWLEDGE_LEDGER_FOLD_RULES__", rules);
  try {
    return await act();
  } finally {
    vi.unstubAllGlobals();
  }
}

// Every install used to fold the whole store again, once for each bundle, and the first commit
// after it ran past the gate's bound (pli_2df5fc7e).
it("folds on from the fold another bundle or release kept when its fold rules are the same", async () => {
  const { ledger, rowsOf } = await readByBundles(["cli.js", "gate.js", "next-release.js"]);
  await builtWithRules("sha256:rules-a", async () => {
    expect(await rowsOf("cli.js")).toBeGreaterThanOrEqual(300);
    expect(await rowsOf("gate.js")).toBeLessThan(300);
    expect(await rowsOf("next-release.js")).toBeLessThan(300);
  });
  expect(readdirSync(ledger)).toHaveLength(1);
});

it("folds from the start when a release changes the fold rules, and leaves the other fold", async () => {
  const { ledger, rowsOf } = await readByBundles(["cli.js"]);
  const rows = (rules: string) => builtWithRules(rules, () => rowsOf("cli.js"));
  expect(await rows("sha256:rules-a")).toBeGreaterThanOrEqual(300);
  expect(await rows("sha256:rules-b")).toBeGreaterThanOrEqual(300);
  expect(readdirSync(ledger)).toHaveLength(2);
  expect(await rows("sha256:rules-a")).toBeLessThan(300);
});

it("removes another code's fold a day after its last write, and only files that are folds", async () => {
  const { ledger, rowsOf } = await readByBundles(["cli.js", "gate.js"]);
  const writtenAgo = (name: string, hours: number) => {
    const at = new Date(Date.now() - hours * 60 * 60 * 1000);
    writeFileSync(resolve(ledger, name), "{}");
    utimesSync(resolve(ledger, name), at, at);
  };
  const unused = `fold-${"0".repeat(64)}.json`;
  const recent = `fold-${"1".repeat(64)}.json`;
  await rowsOf("cli.js");
  const [own] = readdirSync(ledger);
  writtenAgo(unused, 25);
  writtenAgo("fold.json", 25);
  writtenAgo(recent, 23);
  writtenAgo("fold-notes.json", 25);
  await rowsOf("gate.js");
  const left = readdirSync(ledger);
  expect(left).not.toContain(unused);
  expect(left).not.toContain("fold.json");
  expect(left).toHaveLength(4);
  expect(left).toEqual(expect.arrayContaining([own, recent, "fold-notes.json"]));
});

it("notes an unused fold it could not remove, and keeps its own fold all the same", async () => {
  const { ledger, rowsOf } = await readByBundles(["cli.js"]);
  // A directory under a fold's name: the file system refuses to remove it as a file.
  const refusing = resolve(ledger, "fold.json");
  mkdirSync(refusing, { recursive: true });
  const unused = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(refusing, unused, unused);
  expect(await rowsOf("cli.js")).toBeGreaterThanOrEqual(300);
  expect(readKnowledgeStoreFoldNote(dirname(ledger))).toMatchObject({
    reason: "unwritable",
    code: "ERR_FS_EISDIR",
  });
  expect(await rowsOf("cli.js")).toBeLessThan(300);
});

// A process replaces the kept fold once it has folded `FOLD_FILE_EVENTS` (256) past it, not on each
// read: a read that folds fewer leaves the file as it was.
it("replaces the kept fold only after a process folds 256 ledger events past it", async () => {
  const [writer] = await store(1);
  const kept = { ...writer!, directory: await directory() };
  const keptSeq = () =>
    (JSON.parse(readFileSync(keptFoldPath(kept.directory), "utf8")) as { seq: number }).seq;
  for (let session = 1; session <= 300; session += 1) await acknowledge(kept, session);
  const first = keptSeq();

  for (let session = 301; session <= 310; session += 1) await acknowledge(kept, session);
  expect(keptSeq()).toBe(first);

  for (let session = 311; session <= 600; session += 1) await acknowledge(kept, session);
  expect(keptSeq()).toBeGreaterThan(first);
});

it("folds from the start when the kept fold is not a whole fold file", async () => {
  const { storage, directory: storeDirectory } = await keptStore();
  const path = keptFoldPath(storeDirectory);
  writeFileSync(path, readFileSync(path, "utf8").slice(0, 100));
  const read = await readInNewProcess({ ...storage, directory: storeDirectory });
  expect(read.rows).toBeGreaterThanOrEqual(300);
  expect(read.ledger).toEqual(await foldedFromStart(storage));
});

// The directory can hold another store later, as one restored from a backup or made again. The
// event the kept fold ends at is not that store's, whether it holds another event at its sequence
// or none, so the read starts over instead of folding on from another history.
it("folds from the start when the directory's store holds another history than the kept fold", async () => {
  const { directory: storeDirectory } = await keptStore();
  const [other] = await store(1);
  for (let session = 1001; session <= 1400; session += 1) await acknowledge(other!, session);
  const read = await readInNewProcess({ ...other!, directory: storeDirectory });
  expect(read.ledger.acknowledgements.size).toBe(400);
  expect(read.ledger).toEqual(await foldedFromStart(other!));

  const [shorter] = await store(1);
  await acknowledge(shorter!, 7);
  const shorterRead = await readInNewProcess({ ...shorter!, directory: storeDirectory });
  expect(shorterRead.ledger.acknowledgements.size).toBe(1);
  expect(shorterRead.ledger).toEqual(await foldedFromStart(shorter!));
});
