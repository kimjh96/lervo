import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { loadProjectManifest } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import { retiredHubSettings } from "../src/knowledge-retired-hub-settings.js";
import { runCli } from "../src/main.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function initializedProject(): Promise<{ root: string; projectId: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cli-retired-hub-settings-"));
  roots.push(root);
  const quiet = { cwd: root, stdout: () => undefined, stderr: () => undefined };
  expect(await runCli(["init"], quiet)).toBe(0);
  return { root, projectId: (await loadProjectManifest(root)).projectId };
}

async function leaveHubSettings(base: string, projectId: string): Promise<string[]> {
  const config = resolve(base, projectId, "config.json");
  const token = resolve(base, projectId, "secrets", "hub-sync.token");
  await mkdir(resolve(base, projectId, "secrets"), { recursive: true });
  await writeFile(config, "{}\n");
  await writeFile(token, "retired\n", { mode: 0o600 });
  return [config, token];
}

it("finds the Hub settings an earlier release left for this project (ADR-0694)", async () => {
  const { root, projectId } = await initializedProject();
  const nodes = await mkdtemp(resolve(tmpdir(), "lervo-cli-retired-hub-nodes-"));
  roots.push(nodes);
  const expected = await leaveHubSettings(nodes, projectId);

  expect(await retiredHubSettings(root, [nodes])).toEqual(expected);
});

it("reports nothing when only another project left Hub settings (ADR-0694)", async () => {
  const { root } = await initializedProject();
  const nodes = await mkdtemp(resolve(tmpdir(), "lervo-cli-retired-hub-nodes-"));
  roots.push(nodes);
  await leaveHubSettings(nodes, "prj_another_project");

  expect(await retiredHubSettings(root, [nodes])).toEqual([]);
});
