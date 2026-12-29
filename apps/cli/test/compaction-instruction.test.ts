// ADR-1073, ADR-1095: what `PreCompact` tells the provider's summary, and for whom it says nothing.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  COMPACTION_INSTRUCTION,
  COMPACTION_NAMES,
  COMPACTION_NAMES_UNREADABLE,
  compactionInstruction,
} from "../src/compaction-instruction.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { readSessionCheckpoints } from "../src/session-checkpoint.js";
import { writeSessionNames } from "../src/session-names.js";
import { answerPreCompact } from "../src/terminal-checkpoint-hook.js";

const agentId = `agt_${"a".repeat(24)}`;
const absent = { status: "absent" } as const;
const read = (names: readonly string[]) =>
  ({
    status: "read",
    kept: { schemaVersion: 1, at: "2026-12-29T00:00:00.000Z", offset: 0, names },
  }) as const;
const agent = { status: "agent", agent: { agentId, conversationId: null } } as const;
let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-compaction-"));
  await mkdir(join(root, ".git"));
  await mkdir(join(root, ".lervo"));
  await writeFile(join(root, ".lervo", "project.yaml"), "");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "state"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function launched(sessionId: string, agent?: string): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"b".repeat(24)}`,
    sessionId,
    provider: "claude",
    projectId: "prj_compaction0001",
    branch: "lervo/compaction",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    ...(agent === undefined ? {} : { agentId: agent }),
  });
}

async function compacting(sessionId: string, subagentId?: string): Promise<string> {
  const output: string[] = [];
  const io = { cwd: root, stdout: (text: string) => void output.push(text), stderr: () => {} };
  const input = {
    event: "PreCompact" as const,
    providerSessionId: sessionId,
    trigger: "auto" as const,
    ...(subagentId === undefined ? {} : { subagentId }),
  };
  expect(await answerPreCompact(io, "claude", input, performance.now())).toBe(0);
  return output.join("");
}

describe("the decision", () => {
  it("is the instruction only for an agent's session of a provider that takes one", () => {
    expect(compactionInstruction("claude", agent, absent)).toBe(COMPACTION_INSTRUCTION);
    expect(compactionInstruction("codex", agent, absent)).toBeNull();
    expect(compactionInstruction("another", agent, absent)).toBeNull();
    expect(compactionInstruction("claude", { status: "none" }, absent)).toBeNull();
    expect(compactionInstruction("claude", { status: "unreadable" }, absent)).toBeNull();
  });

  it("says that the names could not be read, and still asks", () => {
    expect(compactionInstruction("claude", agent, { status: "unreadable" })).toBe(
      `${COMPACTION_INSTRUCTION}\n\n${COMPACTION_NAMES_UNREADABLE}`,
    );
    expect(compactionInstruction("claude", agent, read([]))).toBe(COMPACTION_INSTRUCTION);
  });

  it("carries the latest names that the provider's answer has room for", () => {
    const names = Array.from({ length: 1_000 }, (_, at) => `docs/a-file-of-the-work/${at}.md`);
    const text = compactionInstruction("claude", agent, read(names))!;
    expect(`${text}\n`.length).toBeLessThanOrEqual(10_000);
    const [before, line] = text.split(`${COMPACTION_NAMES}\n\n`);
    expect(before).toBe(`${COMPACTION_INSTRUCTION}\n\n`);
    const given = line!.split(", ");
    expect(given.length).toBeGreaterThan(100);
    expect(given).toEqual(names.slice(0, given.length));
  });
});

describe("a PreCompact answer", () => {
  it("asks an agent's session for the state of the work and an index, and keeps its checkpoint", async () => {
    await launched("session-agent", agentId);
    expect(await compacting("session-agent")).toBe(`${COMPACTION_INSTRUCTION}\n`);
    expect(await readSessionCheckpoints()).toMatchObject([
      { sessionId: "session-agent", agentId, trigger: "pre_compact" },
    ]);
  });

  it("gives an agent's session the names it used before its last compaction", async () => {
    await launched("session-agent", agentId);
    const names = ["pli_0123abcd", "docs/a.md"];
    await writeSessionNames("session-agent", read(names).kept);
    expect(await compacting("session-agent")).toBe(
      `${COMPACTION_INSTRUCTION}\n\n${COMPACTION_NAMES}\n\npli_0123abcd, docs/a.md\n`,
    );
  });

  it("says nothing to the owner's own session, and still keeps its checkpoint", async () => {
    await launched("session-owner");
    expect(await compacting("session-owner")).toBe("");
    expect(await readSessionCheckpoints()).toHaveLength(1);
  });

  it("says nothing to a subagent of an agent's session, and keeps nothing", async () => {
    await launched("session-agent", agentId);
    expect(await compacting("session-agent", "sub-1")).toBe("");
    expect(await readSessionCheckpoints()).toHaveLength(0);
  });

  it("says nothing when the launch records do not read", async () => {
    const path = hostedLaunchRecordsPath();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ not json");
    expect(await compacting("session-agent")).toBe("");
  });
});
