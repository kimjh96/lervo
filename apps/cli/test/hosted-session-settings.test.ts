import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claudeSessionSettings } from "@lervo/adapter-claude";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeLaunchSettings } from "../src/hosted-session-settings.js";

describe("the settings file of a launch (ADR-1076)", () => {
  const written = claudeSessionSettings("lervo hook");
  const outdated = JSON.stringify({ autoCompactWindow: 200_000, hooks: {} });
  let directory: string;
  let path: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "lervo-settings-"));
    path = join(directory, "session.json");
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it.each([
    ["another setting", outdated],
    ["another hook handler", claudeSessionSettings("an earlier lervo hook")],
  ])("stays as the running session started from it, with %s", async (_, started) => {
    await writeFile(path, started);
    expect(await writeLaunchSettings({ path, content: written }, async () => true)).toEqual({
      content: started,
    });
    expect(await readFile(path, "utf8")).toBe(started);
    expect(await writeLaunchSettings({ path, content: written }, async () => false)).toBeNull();
    expect(await readFile(path, "utf8")).toBe(written);
  });

  it("is written without asking whether the session runs when it is new or says the same", async () => {
    const runs = vi.fn(async () => true);
    await writeLaunchSettings({ path, content: written }, runs);
    expect(await readFile(path, "utf8")).toBe(written);
    await writeLaunchSettings({ path, content: written }, runs);
    expect(await readFile(path, "utf8")).toBe(written);
    expect(runs).not.toHaveBeenCalled();
  });
});
