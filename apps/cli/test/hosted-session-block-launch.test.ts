// ADR-0728: a start, a reopen, and a room participant's launch each build the session block again
// from the current rule set and the agent's current instructions, and write it before the launch
// returns; a Claude Code too old for the snapshot option launches without it and is named.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { addAgentInstruction, registerAgent } from "@lervo/agent-workforce";
import type { HostedLaunch } from "@lervo/adapter-contract";

import { runCli } from "../src/main.js";
import { roomSections } from "../src/room-context.js";
import { readSessionBlockRecord } from "../src/session-block-size.js";
import { sessionBlockAttentionItems } from "../src/session-block-attention.js";
import { readSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import { startWorkspaceFromInstruction } from "../src/workspace-launch-service.js";
import { openWorkspace } from "../src/workspace-open-service.js";
import { joinWorkspaceRoom } from "../src/workspace-room.js";
import { providerRan } from "./provider-ran-fixture.js";

const execute = promisify(execFile);

/** The room text a start shows when all of it fits. */
const roomText = async (...input: Parameters<typeof roomSections>) =>
  (await roomSections(...input))?.map((section) => section.text).join("\n\n") ?? null;
const roots: string[] = [];
const ruleId = `rule_${"c".repeat(24)}`;
const ruleText = `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${ruleId}\n    authority: explicit_user\n---\n\n# Keep replies short\n\nReply in two sentences.\n`;

async function git(root: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...arguments_]);
  return stdout.trim();
}

function io(cwd: string) {
  const stdout: string[] = [];
  return {
    stdout,
    io: {
      cwd,
      stdout: (message: string) => stdout.push(message),
      stderr: () => undefined,
      stdin: async () => "",
    },
  };
}

/** A registered repository with one owner rule file, and a `claude` that reports `version`. */
async function fixture(version: string, help: string | null) {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-session-block-")));
  roots.push(root);
  const repository = resolve(root, "app");
  const state = resolve(root, "state");
  const bin = resolve(root, "bin");
  await mkdir(repository);
  await mkdir(bin);
  await writeFile(
    resolve(bin, "claude"),
    `#!/bin/sh\ncase "$1" in\n  --version) echo '${version} (Claude Code)' ;;\n  --help) ${help === null ? "exit 1" : `printf '%s\\n' '${help}'`} ;;\nesac\nexit 0\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  vi.stubEnv("LERVO_WORKSPACES_HOME", resolve(root, "workspaces"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", resolve(root, "claude"));
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  await git(repository, "init", "--initial-branch", "main");
  await git(repository, "config", "user.email", "lervo-test@example.invalid");
  await git(repository, "config", "user.name", "Lervo Test");
  await writeFile(resolve(repository, "README.md"), "app\n");
  expect(await runCli(["init", "--root", repository, "--name", "app"], io(root).io)).toBe(0);
  await mkdir(resolve(repository, "docs/instructions/generated"), { recursive: true });
  await writeFile(resolve(repository, `docs/instructions/generated/${ruleId}.md`), ruleText);
  await git(repository, "add", "-A");
  await git(repository, "commit", "-m", "base");
  const registered = io(root);
  expect(
    await runCli(
      [
        "repository",
        "register",
        "--root",
        repository,
        "--registry",
        resolve(state, "repositories.json"),
        "--write",
        "--json",
      ],
      registered.io,
    ),
  ).toBe(0);
  const { registration } = JSON.parse(registered.stdout.join("")) as {
    registration: { projectId: string };
  };
  return { repository, projectId: registration.projectId };
}

/** The session block file a launch passes, or null. */
async function blockOf(launch: HostedLaunch): Promise<string | null> {
  const at = launch.arguments.indexOf("--append-system-prompt-file");
  if (at < 0) return null;
  expect(launch.arguments.slice(at + 2, at + 4)).toEqual(["--system-prompt-snapshot", "off"]);
  return readFile(launch.arguments[at + 1]!, "utf8");
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the session block at every hosted launch (ADR-0728)", () => {
  it("is written from the current set and instructions at a start, a reopen, and a participant's launch", async () => {
    const app = await fixture(
      "2.1.330",
      "  --append-system-prompt <prompt>\n  --system-prompt-snapshot <on|off>  Record it once",
    );
    const lead = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "developer",
      origin: "team",
    });
    const persona = await addAgentInstruction({
      repositoryRoot: app.repository,
      agentId: lead.agentId,
      expectedRevision: lead.revision,
      kind: "persona",
      text: "차분하고 짧게 말해요.",
      source: { via: "terminal", messageIds: [], saidAt: "2026-12-06T00:00:00.000Z" },
    });
    const started = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
      participants: [lead.agentId],
    });
    const first = await blockOf(started.launch);
    expect(first?.split("\n")[0]).toMatch(
      /^Lervo session block: owner rules sha256:[0-9a-f]{64}; instructions sha256:[0-9a-f]{64}\.$/u,
    );
    expect(first).not.toContain("Lervo knowledge v");
    expect(first).toContain(`Owner rule ${ruleId}:`);
    expect(first).toContain("Reply in two sentences.");
    expect(first).toContain("- (persona) 차분하고 짧게 말해요.");
    const launchId = started.launch.environment.LERVO_LAUNCH_ID;
    expect(launchId).toMatch(/^lch_[0-9a-f]{24}$/u);
    // The hooks of this launch find what it carried, under the main checkout's Lervo state.
    const evidence = await readSessionPromptEvidence({
      evidenceRoot: app.repository,
      provider: "claude",
      providerSessionId: started.sessionId,
      environment: { LERVO_LAUNCH_ID: launchId },
    });
    expect(evidence?.rules.map((rule) => rule.ruleId)).toEqual([ruleId]);
    expect(
      await readSessionPromptEvidence({
        evidenceRoot: app.repository,
        provider: "claude",
        providerSessionId: started.sessionId,
        environment: {},
      }),
    ).toBeNull();

    // The owner adds an instruction; the reopen's resume carries it, under a new launch ID.
    await addAgentInstruction({
      repositoryRoot: app.repository,
      agentId: lead.agentId,
      expectedRevision: persona.revision,
      kind: "habit",
      text: "밝고 짧은 해요체로 말해요.",
      source: { via: "terminal", messageIds: [], saidAt: "2026-12-06T00:01:00.000Z" },
    });
    await providerRan(started.sessionId, started.launch.workingDirectory);
    const opened = await openWorkspace(started.workspaceId);
    expect(opened.resumed).toBe(true);
    expect(opened.launch.arguments).toContain("--resume");
    const reopened = await blockOf(opened.launch);
    expect(reopened).toContain("- (habit) 밝고 짧은 해요체로 말해요.");
    expect(reopened?.split("\n")[0]).not.toBe(first?.split("\n")[0]);
    expect(opened.launch.environment.LERVO_LAUNCH_ID).not.toBe(launchId);
    // The room text leaves out the instructions the reopened launch's block holds, and only those.
    const reopenedEvidence = await readSessionPromptEvidence({
      evidenceRoot: app.repository,
      provider: "claude",
      providerSessionId: started.sessionId,
      environment: { LERVO_LAUNCH_ID: opened.launch.environment.LERVO_LAUNCH_ID! },
    });
    const carried = await roomText(started.sessionId, {
      launchInstructionsDigest: reopenedEvidence!.instructionsDigest,
    });
    expect(carried).not.toContain("밝고 짧은 해요체로 말해요.");
    expect(carried).toContain("Lervo room: you are");
    const stale = await roomText(started.sessionId, {
      launchInstructionsDigest: evidence!.instructionsDigest,
    });
    expect(stale).toContain("- (habit) 밝고 짧은 해요체로 말해요.");

    // The room guide is the same at every start, so the launch's block holds it and the room text
    // leaves it out; a session whose launch holds another guide, or none, gets it whole (ADR-0919).
    const guideLine = "Never message another session through a provider's own tools";
    expect(reopened).toContain(guideLine);
    expect(reopened).toContain(`--started-by ${lead.agentId}`);
    expect(
      await roomText(started.sessionId, { launchGuideDigest: reopenedEvidence!.guideDigest! }),
    ).not.toContain(guideLine);
    expect(
      await roomText(started.sessionId, { launchGuideDigest: `sha256:${"0".repeat(64)}` }),
    ).toContain(guideLine);
    expect(carried).toContain(guideLine);

    // A participant's own launches carry the rules and only its own instructions.
    const researcher = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "researcher",
      origin: "team",
    });
    const joined = await joinWorkspaceRoom({
      workspaceId: started.workspaceId,
      agentId: researcher.agentId,
      instruction: "Is the Retry-After header in seconds?",
    });
    await providerRan(joined.sessionId, joined.launch.workingDirectory);
    const again = await joinWorkspaceRoom({
      workspaceId: started.workspaceId,
      agentId: researcher.agentId,
    });
    expect(again.resumed).toBe(true);
    const member = await blockOf(again.launch);
    expect(member).toContain("Reply in two sentences.");
    expect(member).not.toContain("차분하고 짧게 말해요.");

    // A block within the notice size gives no notice.
    const record = await readSessionBlockRecord(app.repository);
    expect(record.sessionBlock?.rules).toBe(1);
    // The size the owner is asked to act on leaves the guide out: no rule of theirs shortens it.
    expect(record.sessionBlock?.characters).toBeLessThan(member!.length - 2_000);
    expect(sessionBlockAttentionItems(record)).toEqual([]);
  });

  it("launches without the block on a Claude Code without the snapshot option, and names its version", async () => {
    const app = await fixture("2.0.9", "  --append-system-prompt <prompt>");
    const started = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
    });
    expect(started.launch.arguments).not.toContain("--append-system-prompt-file");
    expect(started.launch.arguments).not.toContain("--system-prompt-snapshot");
    expect(started.launch.environment.LERVO_LAUNCH_ID).toBeUndefined();
    const items = sessionBlockAttentionItems(await readSessionBlockRecord(app.repository));
    expect(items).toEqual([
      expect.objectContaining({
        kind: "session_block_unsupported",
        provider: "claude",
        version: "2.0.9",
        actionOwner: "user",
        requiresUserAction: true,
        blocking: false,
      }),
    ]);
  });

  it("launches without the block when --help cannot be read, and asks the owner nothing", async () => {
    const app = await fixture("2.1.330", null);
    const started = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
    });
    expect(started.launch.arguments).not.toContain("--append-system-prompt-file");
    expect(sessionBlockAttentionItems(await readSessionBlockRecord(app.repository))).toEqual([
      expect.objectContaining({
        kind: "session_block_unchecked",
        provider: "claude",
        version: "2.1.330",
        reason: "help_failed",
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
      }),
    ]);
  });
});
