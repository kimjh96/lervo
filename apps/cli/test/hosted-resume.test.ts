import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeTranscriptPath, createClaudeHostedSessionAdapter } from "@lervo/adapter-claude";
import type { HostedSessionAdapter } from "@lervo/adapter-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resumesSession } from "../src/hosted-resume.js";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("whether a hosted launch resumes its session", () => {
  it("resumes a Claude session only once Claude Code keeps its transcript", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-resume-"));
    roots.push(root);
    vi.stubEnv("CLAUDE_CONFIG_DIR", resolve(root, "claude"));
    const adapter = createClaudeHostedSessionAdapter();
    const session = {
      sessionId: "11111111-2222-4333-8444-555555555555",
      workingDirectory: resolve(root, "worktree"),
    };
    // A session the core prepared that no provider ever ran, such as a newly hired agent's.
    expect(await resumesSession(adapter, session)).toBe(false);

    const transcript = claudeTranscriptPath(session);
    await mkdir(resolve(transcript, ".."), { recursive: true });
    await writeFile(transcript, "");
    expect(await resumesSession(adapter, session)).toBe(true);
  });

  it("never resumes for a provider that cannot, and resumes as before where it cannot tell", async () => {
    const session = { sessionId: "s", workingDirectory: "/nowhere" };
    const without = (resume: boolean) =>
      ({ capabilities: { resume } }) as unknown as HostedSessionAdapter;
    expect(await resumesSession(without(false), session)).toBe(false);
    expect(await resumesSession(without(true), session)).toBe(true);
  });
});
