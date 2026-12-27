import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { afterEach, beforeEach, expect, it } from "vitest";

import { runCli } from "../src/main.js";

const PAGE = "docs/knowledge/index.md";
const NOTE = "A note that a person wrote.";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-generated-hand-edit-"));
  execFileSync("git", ["init", "--quiet", root]);
  await writeFile(resolve(root, "main.ts"), "export const value = 1;\n");
  await run("init");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<string> {
  const lines: string[] = [];
  const write = (line: string): void => void lines.push(line);
  const code = await runCli(args, { cwd: root, stdout: write, stderr: write });
  expect([code, code === 0 ? "" : lines.join("")]).toEqual([0, ""]);
  return lines.join("");
}

async function refresh(): Promise<{ undo?: string }> {
  const { planId } = JSON.parse(await run("migrate", "knowledge", "--json")) as { planId: string };
  const applied = await run("migrate", "knowledge", "--apply", planId, "--json");
  return (JSON.parse(applied) as { notice: { undo?: string } }).notice;
}

const page = (): Promise<string> => readFile(resolve(root, PAGE), "utf8");
const kept = async (): Promise<string[]> =>
  (await readdir(resolve(resolveProjectPaths(root).data, "backups"))).filter((name) =>
    name.startsWith("lbk_"),
  );

it("keeps and names the undo of a refresh that replaces a person's edit", async () => {
  await refresh();
  const before = await kept();
  await appendFile(resolve(root, PAGE), `\n${NOTE}\n`);

  const { undo } = await refresh();
  const added = (await kept()).filter((name) => !before.includes(name));
  expect(await page()).not.toContain(NOTE);
  expect(added).toHaveLength(1);
  expect(undo).toBe(`lervo state restore ${added[0]} --root ${root}`);

  await run("state", "restore", added[0]!);
  expect(await page()).toContain(NOTE);
}, 120_000);
