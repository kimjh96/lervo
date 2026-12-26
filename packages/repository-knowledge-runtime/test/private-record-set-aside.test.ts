import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pruneExpiredAgentTurns } from "../src/instruction-capture-agent-turn.js";
import {
  MAXIMUM_PRIVATE_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "../src/instruction-capture-private-file.js";
import {
  readSetAsidePrivateRecords,
  setAsidePrivateRecord,
} from "../src/private-record-set-aside.js";

// pli_3f687473: a private record that is there and does not read is not an absent one.

const DIRECTORY = ".lervo/state/knowledge/agent-memory";
const NAME = "growth.json";
const SET_ASIDE = ".lervo/state/knowledge/set-aside";
const DAY_MS = 86_400_000;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-private-record-"));
  roots.push(root);
  return root;
}

async function put(root: string, text: string): Promise<string> {
  const path = resolve(root, DIRECTORY, NAME);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

const kept = (root: string) => readSetAsidePrivateRecords(root, new Date());

describe("a private record that does not read", () => {
  it("is null, with nothing kept, only when there is none", async () => {
    const root = await repository();
    expect(await readPrivate(root, DIRECTORY, NAME)).toBeNull();
    expect(await kept(root)).toEqual([]);
    await writePrivate(root, DIRECTORY, NAME, { held: 1 });
    expect(await readPrivate(root, DIRECTORY, NAME)).toEqual({ held: 1 });
    expect(await kept(root)).toEqual([]);
  });

  it.each([
    ["size", JSON.stringify("x".repeat(MAXIMUM_PRIVATE_RECORD_BYTES))],
    ["json", '{"agents": {'],
  ])("is kept whole and named when it fails by %s", async (reason, text) => {
    const root = await repository();
    await put(root, text);
    expect(await readPrivate(root, DIRECTORY, NAME)).toBeNull();
    const records = await kept(root);
    expect(records).toEqual([expect.objectContaining({ path: `${DIRECTORY}/${NAME}`, reason })]);
    // What the module writes next replaces nothing.
    await writePrivate(root, DIRECTORY, NAME, { restarted: true });
    expect(await readFile(resolve(root, records[0]!.keptAt), "utf8")).toBe(text);
    expect(await readPrivate(root, DIRECTORY, NAME)).toEqual({ restarted: true });
  });

  it("is kept whole and named when its reader does not know its shape", async () => {
    const root = await repository();
    const text = '{"schemaVersion":9,"held":[1,2]}';
    await put(root, text);
    const knows = (value: unknown) => (value as { schemaVersion?: unknown }).schemaVersion === 1;
    expect(await readPrivate(root, DIRECTORY, NAME, undefined, knows)).toBeNull();
    const records = await kept(root);
    expect(records).toEqual([
      expect.objectContaining({ path: `${DIRECTORY}/${NAME}`, reason: "shape" }),
    ]);
    expect(await readFile(resolve(root, records[0]!.keptAt), "utf8")).toBe(text);
    await writePrivate(root, DIRECTORY, NAME, { schemaVersion: 1 });
    expect(await readPrivate(root, DIRECTORY, NAME, undefined, knows)).toEqual({
      schemaVersion: 1,
    });
  });

  it("is named by its own path when it is private state outside the knowledge folder", async () => {
    const root = await repository();
    await mkdir(resolve(root, ".lervo/state"), { recursive: true });
    await writeFile(resolve(root, ".lervo/state/turn-governance.json"), "{");
    expect(await readPrivate(root, ".lervo/state", "turn-governance.json")).toBeNull();
    const [record] = await kept(root);
    expect(record).toMatchObject({ path: ".lervo/state/turn-governance.json", reason: "json" });
    expect(record!.keptAt.startsWith(`${SET_ASIDE}/`)).toBe(true);
  });

  it("is moved, never followed, when it is a link", async () => {
    const root = await repository();
    const target = resolve(root, "elsewhere.json");
    await writeFile(target, '{"held": 1}');
    await mkdir(resolve(root, DIRECTORY), { recursive: true });
    await symlink(target, resolve(root, DIRECTORY, NAME));
    expect(await readPrivate(root, DIRECTORY, NAME)).toBeNull();
    expect(await kept(root)).toEqual([expect.objectContaining({ reason: "file" })]);
    expect(await readFile(target, "utf8")).toBe('{"held": 1}');
  });

  it.skipIf(process.getuid?.() === 0)("throws when it cannot be opened, and stays", async () => {
    const root = await repository();
    const path = await put(root, '{"held": 1}');
    await chmod(path, 0o000);
    await expect(readPrivate(root, DIRECTORY, NAME)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(path, 0o600);
    expect(await readPrivate(root, DIRECTORY, NAME)).toEqual({ held: 1 });
  });

  it("reads within the bound its reader names", async () => {
    const root = await repository();
    const value = "x".repeat(MAXIMUM_PRIVATE_RECORD_BYTES);
    const bound = 2 * MAXIMUM_PRIVATE_RECORD_BYTES;
    await writePrivate(root, DIRECTORY, NAME, value, bound);
    expect(await readPrivate(root, DIRECTORY, NAME, bound)).toBe(value);
  });

  it("is never written: a write over the bound is refused and the record before it stays", async () => {
    const root = await repository();
    await writePrivate(root, DIRECTORY, NAME, { held: 1 });
    await expect(
      writePrivate(root, DIRECTORY, NAME, "x".repeat(MAXIMUM_PRIVATE_RECORD_BYTES)),
    ).rejects.toMatchObject({ code: "private_record_too_large" });
    expect(await readPrivate(root, DIRECTORY, NAME)).toEqual({ held: 1 });
    expect(await readdir(resolve(root, DIRECTORY))).toEqual([NAME]);
  });

  it("leaves a record that replaced the one that did not read", async () => {
    const root = await repository();
    await put(root, '{"held": 1}');
    const input = { root, directory: DIRECTORY, name: NAME, reason: "json" as const };
    expect(await setAsidePrivateRecord({ ...input, inode: -1 })).toBe(false);
    expect(await readPrivate(root, DIRECTORY, NAME)).toEqual({ held: 1 });
    expect(await kept(root)).toEqual([]);
    // One already gone is not moved either.
    await rm(resolve(root, DIRECTORY, NAME));
    expect(await setAsidePrivateRecord({ ...input, inode: -1 })).toBe(false);
  });

  it("is listed oldest first for 30 days, then removed by the next one kept", async () => {
    const root = await repository();
    const now = Date.now();
    const directory = resolve(root, SET_ASIDE);
    await mkdir(directory, { recursive: true });
    const name = (days: number) => `agent-memory--unused.json.size.${now - days * DAY_MS}`;
    for (const days of [1, 29, 31]) await writeFile(resolve(directory, name(days)), "x");
    await writeFile(resolve(directory, "note.txt"), "not Lervo's");
    expect((await kept(root)).map((record) => record.keptAt)).toEqual(
      [29, 1].map((days) => `${SET_ASIDE}/${name(days)}`),
    );
    await put(root, "{");
    await readPrivate(root, DIRECTORY, NAME);
    const names = await readdir(directory);
    expect(names).toHaveLength(4);
    expect(names).toContain("note.txt");
    expect(names).not.toContain(name(31));
  });

  it("is no slot still being written, which goes with its time and never aside", async () => {
    const root = await repository();
    const slots = resolve(root, ".lervo/state/knowledge/instruction-capture/agent-turns");
    await mkdir(slots, { recursive: true });
    const now = new Date();
    const old = new Date(now.getTime() - DAY_MS);
    const [fresh, left] = [`.capture-${randomUUID()}.tmp`, `.capture-${randomUUID()}.tmp`];
    await writeFile(resolve(slots, fresh), '{"text":');
    await writeFile(resolve(slots, left), '{"text":');
    await utimes(resolve(slots, left), old, old);
    await pruneExpiredAgentTurns(root, now);
    expect(await readdir(slots)).toEqual([fresh]);
    expect(await kept(root)).toEqual([]);
  });
});
