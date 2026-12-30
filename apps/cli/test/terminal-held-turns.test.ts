// pli_eaab4a96: when a turn that a first `Stop` held had opened, for the prompt that comes inside it.
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { keepHeldTurn, takeHeldTurn } from "../src/terminal-held-turns.js";
import { OPEN_TERMINAL_TURN_EXPIRY_MS } from "../src/terminal-open-turns.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function newRoot(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-held-turns-"));
  roots.push(root);
  return root;
}
const heldFiles = (root: string) => resolve(root, ".lervo/state/terminal-integration/held-turns");
const a = `sha256:${"a".repeat(64)}`;
const b = `sha256:${"b".repeat(64)}`;
const opened = "2026-12-30T00:00:00.000Z";
const after = (ms: number) => new Date(Date.parse(opened) + ms);

it("is given once, to its own session, and leaves no file", async () => {
  const root = await newRoot();
  expect(await takeHeldTurn(root, a, after(1))).toBeNull();
  await keepHeldTurn(root, a, opened);
  expect(await takeHeldTurn(root, b, after(1))).toBeNull();
  expect(await takeHeldTurn(root, a, after(1))).toBe(opened);
  expect(await takeHeldTurn(root, a, after(1))).toBeNull();
  expect(await readdir(heldFiles(root))).toEqual([]);
});

it("is gone once the turn ended, and past the time a turn stays open", async () => {
  const root = await newRoot();
  await keepHeldTurn(root, a, opened);
  await keepHeldTurn(root, a, null);
  expect(await takeHeldTurn(root, a, after(1))).toBeNull();
  await keepHeldTurn(root, a, opened);
  expect(await takeHeldTurn(root, a, after(OPEN_TERMINAL_TURN_EXPIRY_MS + 1))).toBeNull();
});

it("fails on words that are no time, and gives them once", async () => {
  const root = await newRoot();
  await keepHeldTurn(root, a, "yesterday");
  await expect(takeHeldTurn(root, a, after(1))).rejects.toThrow("held_turn_malformed");
  expect(await takeHeldTurn(root, a, after(1))).toBeNull();
});

it("removes what sessions that never returned left, a day later", async () => {
  const root = await newRoot();
  await keepHeldTurn(root, b, opened);
  const [left] = await readdir(heldFiles(root));
  await writeFile(resolve(heldFiles(root), ".cut-off.tmp"), "");
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const name of [left!, ".cut-off.tmp"])
    await utimes(resolve(heldFiles(root), name), old, old);
  await keepHeldTurn(root, a, opened);
  expect(await readdir(heldFiles(root))).toEqual([`ses_${"a".repeat(64)}`]);
});
