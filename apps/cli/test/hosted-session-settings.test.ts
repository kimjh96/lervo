import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claudeSessionSettings, createClaudeHostedSessionAdapter } from "@lervo/adapter-claude";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeLaunchSettings } from "../src/hosted-session-settings.js";

describe("the settings file of a launch (ADR-1076)", () => {
  const adapter = createClaudeHostedSessionAdapter("claude");
  const written = claudeSessionSettings("lervo hook");
  const outdated = JSON.stringify({ autoCompactWindow: 200_000, hooks: {} });
  let directory: string;
  let path: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "lervo-settings-"));
    path = join(directory, "session.json");
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it("stays as the running session started from it, which is all that says it is outdated", async () => {
    await writeFile(path, outdated);
    await writeLaunchSettings(adapter, { path, content: written }, async () => true);
    expect(await readFile(path, "utf8")).toBe(outdated);
    await writeLaunchSettings(adapter, { path, content: written }, async () => false);
    expect(await readFile(path, "utf8")).toBe(written);
  });

  it("is written without asking whether the session runs when it is new or not outdated", async () => {
    const runs = vi.fn(async () => true);
    await writeLaunchSettings(adapter, { path, content: written }, runs);
    expect(await readFile(path, "utf8")).toBe(written);
    const later = claudeSessionSettings("another lervo hook");
    await writeLaunchSettings(adapter, { path, content: later }, runs);
    expect(await readFile(path, "utf8")).toBe(later);
    expect(runs).not.toHaveBeenCalled();
  });
});
