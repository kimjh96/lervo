import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { keepKnowledgeStores } from "../src/knowledge-store-keeper.js";
import type {
  KnowledgeStoreLocation,
  KnowledgeStoreStorage,
} from "../src/knowledge-store-storage.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-store-keeper-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

/** A keeper over stores that only say when they were opened and closed, with a database in `roots`. */
async function keeper(...roots: string[]) {
  const log: string[] = [];
  const state = {
    schema: 20,
    failing: false,
    opened: 0,
    closing: Promise.resolve(),
    opening: Promise.resolve(),
  };
  const file = (root: string) => join(home, root, "events.sqlite");
  const make = async (directory: string) => {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "events.sqlite"), "", { flag: "a" });
  };
  await Promise.all(roots.map((root) => make(join(home, root))));
  const stores = keepKnowledgeStores({
    locate: (root) =>
      Promise.resolve({
        directory: join(home, root),
        writableEventSchemaVersion: state.schema,
        manifest: { projectId: root },
      } as unknown as KnowledgeStoreLocation),
    open: async ({ directory, manifest }) => {
      if (state.failing) throw new Error("no store");
      await make(directory);
      const name = `${manifest.projectId}#${(state.opened += 1)}`;
      log.push(`open ${name}`);
      await state.opening;
      return {
        name,
        manifest,
        close: async () => {
          await state.closing;
          log.push(`close ${name}`);
        },
      } as unknown as KnowledgeStoreStorage;
    },
  });
  return { stores, log, state, file };
}
const NINE = Array.from({ length: 9 }, (_, index) => `s${index}`);
const nameOf = (storage: KnowledgeStoreStorage) => (storage as unknown as { name: string }).name;

it("gives one open store to uses that follow each other and to uses at once", async () => {
  const { stores, log } = await keeper("a");
  const first = await stores.open("a");
  await first.close();
  const both = await Promise.all([stores.open("a"), stores.open("a")]);
  expect(both.map(nameOf)).toEqual(["a#1", "a#1"]);
  await Promise.all(both.map((each) => each.close()));
  expect(log).toEqual(["open a#1"]);
});

it("opens one store for uses at once that find none open", async () => {
  const { stores, log } = await keeper("a");
  await (await stores.open("a")).close();
  await stores.close();
  const fresh = await keeper("a");
  await Promise.all([fresh.stores.open("a"), fresh.stores.open("a")]);
  expect(log).toEqual(["open a#1", "close a#1"]);
  expect(fresh.log).toEqual(["open a#1"]);
});

it("opens a database anew that was replaced or removed, and closes the old one", async () => {
  const { stores, log, file } = await keeper("a");
  await (await stores.open("a")).close();
  await writeFile(`${file("a")}.new`, "");
  await rename(`${file("a")}.new`, file("a"));
  expect(nameOf(await stores.open("a"))).toBe("a#2");
  await rm(file("a"));
  expect(nameOf(await stores.open("a"))).toBe("a#3");
  // The second is still in use.
  expect(log).toEqual(["open a#1", "close a#1", "open a#2", "open a#3"]);
});

it("opens a database anew that was replaced while it was being opened", async () => {
  const { stores, log, state, file } = await keeper("a");
  let opened = () => {};
  state.opening = new Promise((done) => (opened = done));
  const first = stores.open("a");
  await vi.waitFor(() => expect(log).toEqual(["open a#1"]));
  await writeFile(`${file("a")}.new`, "");
  await rename(`${file("a")}.new`, file("a"));
  opened();
  await (await first).close();
  await (await stores.open("a")).close();
  await (await stores.open("a")).close();
  expect(log).toEqual(["open a#1", "close a#1", "open a#2"]);
});

it("opens a store that its first use made once more, and then keeps it", async () => {
  const { stores, log } = await keeper();
  for (let use = 0; use < 3; use += 1) await (await stores.open("new")).close();
  expect(log).toEqual(["open new#1", "close new#1", "open new#2"]);
});

it("opens a store anew that was removed after its first use made it", async () => {
  const { stores, log, file } = await keeper();
  await (await stores.open("new")).close();
  await rm(file("new"));
  expect(nameOf(await stores.open("new"))).toBe("new#2");
  expect(log).toEqual(["open new#1", "close new#1", "open new#2"]);
});

it("closes a store that was replaced during its use when the last use ends, once", async () => {
  const { stores, log, file } = await keeper("a");
  const [one, two] = [await stores.open("a"), await stores.open("a")];
  await rm(file("a"));
  await (await stores.open("a")).close();
  await one.close();
  await one.close();
  expect(log).not.toContain("close a#1");
  await two.close();
  expect(log).toContain("close a#1");
  expect(log).not.toContain("close a#2");
});

it("shares no store between two schemas or two waits for the write lock", async () => {
  const { stores, state } = await keeper("a");
  const names = [
    nameOf(await stores.open("a")),
    nameOf(await stores.open("a", { busyTimeoutMs: 5 })),
  ];
  state.schema = 21;
  names.push(nameOf(await stores.open("a")));
  expect(names).toEqual(["a#1", "a#2", "a#3"]);
});

it("holds eight stores, and closes the one unused the longest for a ninth", async () => {
  const { stores, log } = await keeper(...NINE);
  for (let index = 0; index < 8; index += 1) await (await stores.open(`s${index}`)).close();
  await (await stores.open("s0")).close();
  expect(log.filter((line) => line.startsWith("close"))).toEqual([]);
  await (await stores.open("s8")).close();
  expect(log.filter((line) => line.startsWith("close"))).toEqual(["close s1#2"]);
});

it("opens one store for two uses at once while the one it replaces still closes", async () => {
  const { stores, log, state } = await keeper(...NINE);
  for (let index = 0; index < 8; index += 1) await (await stores.open(`s${index}`)).close();
  let closed = () => {};
  state.closing = new Promise((done) => (closed = done));
  const first = stores.open("s8");
  const second = stores.open("s8");
  // Either use may be the one that closes the store in the way, so the first to open is waited for.
  await Promise.race([first, second]);
  closed();
  expect(nameOf(await first)).toBe(nameOf(await second));
  expect(log.filter((line) => line.startsWith("open s8"))).toHaveLength(1);
});

it("keeps no store that failed to open", async () => {
  const { stores, log, state } = await keeper("a");
  state.failing = true;
  await expect(stores.open("a")).rejects.toThrow("no store");
  state.failing = false;
  expect(nameOf(await stores.open("a"))).toBe("a#1");
  expect(log).toEqual(["open a#1"]);
});

it("closes what is unused at once, what is used at its end, and keeps nothing afterwards", async () => {
  const { stores, log } = await keeper("idle", "used");
  await (await stores.open("idle")).close();
  const used = await stores.open("used");
  await stores.close();
  expect(log).toContain("close idle#1");
  expect(log).not.toContain("close used#2");
  await used.close();
  await (await stores.open("late")).close();
  expect(log.slice(-3)).toEqual(["close used#2", "open late#3", "close late#3"]);
});
