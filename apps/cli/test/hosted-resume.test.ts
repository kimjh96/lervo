import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeTranscriptPath, createClaudeHostedSessionAdapter } from "@lervo/adapter-claude";
import { HOSTED_TRANSCRIPT_BOUND_BYTES, type HostedSessionAdapter } from "@lervo/adapter-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { continuesSession, sessionContinuation } from "../src/hosted-resume.js";

const roots: string[] = [];
/** A resting session whose launcher carries the conversation to one that continues it. */
const carriedRest = { runs: false, carried: true };

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("how a hosted launch continues its session", () => {
  it("resumes a running session, starts an unrecorded one, and rotates one at the bound", () => {
    const bound = HOSTED_TRANSCRIPT_BOUND_BYTES;
    const carried = true;
    expect(sessionContinuation({ runs: true, recordBytes: bound * 4, carried })).toBe("resume");
    expect(sessionContinuation({ runs: false, recordBytes: null, carried })).toBe("start");
    expect(sessionContinuation({ runs: false, recordBytes: 0, carried })).toBe("resume");
    expect(sessionContinuation({ runs: false, recordBytes: bound - 1, carried })).toBe("resume");
    expect(sessionContinuation({ runs: false, recordBytes: bound, carried })).toBe("rotate");
    expect(sessionContinuation({ runs: false, recordBytes: "unmeasured", carried })).toBe("resume");
  });

  it("resumes a session at the bound for a launcher that does not carry the conversation", () => {
    // Rotating there would remove the only record its conversation is rebuilt from (ADR-0821).
    const recordBytes = HOSTED_TRANSCRIPT_BOUND_BYTES * 4;
    expect(sessionContinuation({ runs: false, recordBytes, carried: false })).toBe("resume");
    expect(sessionContinuation({ runs: false, recordBytes: null, carried: false })).toBe("start");
  });

  it("measures Claude Code's transcript of a resting session", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-resume-"));
    roots.push(root);
    vi.stubEnv("CLAUDE_CONFIG_DIR", resolve(root, "claude"));
    const adapter = createClaudeHostedSessionAdapter();
    const session = {
      sessionId: "11111111-2222-4333-8444-555555555555",
      workingDirectory: resolve(root, "worktree"),
    };
    // A session the core prepared that no provider ever ran, such as a newly hired agent's.
    expect(await continuesSession(adapter, session, carriedRest)).toBe("start");

    const transcript = claudeTranscriptPath(session);
    await mkdir(resolve(transcript, ".."), { recursive: true });
    await writeFile(transcript, "");
    expect(await continuesSession(adapter, session, carriedRest)).toBe("resume");

    // A sparse file reaches the bound without writing it.
    await truncate(transcript, HOSTED_TRANSCRIPT_BOUND_BYTES);
    expect(await continuesSession(adapter, session, carriedRest)).toBe("rotate");
    expect(await continuesSession(adapter, session, { runs: false, carried: false })).toBe(
      "resume",
    );
    expect(await continuesSession(adapter, session, { runs: true, carried: true })).toBe("resume");
  });

  it("never resumes for a provider that cannot, and resumes as before where it cannot measure", async () => {
    const session = { sessionId: "s", workingDirectory: "/nowhere" };
    const without = (resume: boolean) =>
      ({ capabilities: { resume } }) as unknown as HostedSessionAdapter;
    expect(await continuesSession(without(false), session, carriedRest)).toBeNull();
    expect(await continuesSession(without(true), session, carriedRest)).toBe("resume");
  });
});
