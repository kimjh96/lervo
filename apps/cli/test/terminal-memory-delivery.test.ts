import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry, AgentMemoryWait } from "@lervo/repository-knowledge";
import { recordAgentMemory } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { runAgentMemoryReadCommand } from "../src/agent-memory-read-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { deliverPromptMemory } from "../src/terminal-memory-delivery.js";
import { deliveries, io, repository, sessionStart, tool } from "./knowledge-delivery-fixture.js";

// ADR-0693: an agent's own memory through the same hooks as owner rules.
/** The agent each repository hires; only a registered agent records its memory. */
let agentId = "";
const here = `wsp_${"d".repeat(24)}`;
/** The user state directory holding the hosted launch record of the agent's session. */
let stateDirectory = "";
const sessionId = "0f8a2c1e-9b7d-4e3f-8a6b-5c4d3e2f1a0b";
// The test runs as the owner, not as whichever agent session runs the suite.
beforeEach(() => {
  for (const name of ["LERVO_AGENT_ID", "LERVO_CONVERSATION_ID", "CLAUDE_CODE_SESSION_ID"])
    vi.stubEnv(name, "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  if (stateDirectory !== "") await rm(stateDirectory, { recursive: true, force: true });
  stateDirectory = "";
});

/** Records the hosted launch of the agent's Claude session; only that session uses its memory. */
async function launchSession(): Promise<void> {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-memory-delivery-state-"));
  await recordHostedLaunch(hostedLaunchRecordsPath(sessionEnvironment()), {
    schemaVersion: 1,
    workspaceId: here,
    sessionId,
    provider: "claude",
    projectId: "prj_agentmemory01",
    branch: "lervo/agent-memory",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    agentId,
  });
}

/** The environment of the agent's hosted Claude session. */
const sessionEnvironment = (): Record<string, string> => ({
  LERVO_AGENT_ID: agentId,
  LERVO_CONVERSATION_ID: here,
  LERVO_USER_STATE_DIRECTORY: stateDirectory,
  CLAUDE_CODE_SESSION_ID: sessionId,
});

async function remember(root: string, args: string[]) {
  const output = io(root);
  expect(
    await runAgentMemoryCommand(["record", ...args], output.value, sessionEnvironment()),
    output.stderr.join(""),
  ).toBe(0);
}

async function agentRepository() {
  const root = await repository(21);
  const hired = io(root);
  expect(
    await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value),
    hired.stderr.join(""),
  ).toBe(0);
  agentId = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  await launchSession();
  await remember(root, [
    "--kind",
    "decision",
    "--subject",
    "apps/layout",
    "--text",
    "Keep one command per module under apps.",
    "--path",
    "apps/",
  ]);
  await remember(root, [
    "--kind",
    "commitment",
    "--subject",
    "review/888",
    "--text",
    "Ask Orin to review the schema pull request.",
    "--anchor",
    "pr:o/r#888",
    "--closes-on",
    "pr:o/r#888",
  ]);
  return root;
}

describe("agent memory through terminal hooks (ADR-0693)", () => {
  it("starts an agent session with subject lines, then gives text where its scope matches", async () => {
    const root = await agentRepository();
    vi.stubEnv("LERVO_AGENT_ID", agentId);
    vi.stubEnv("LERVO_CONVERSATION_ID", here);
    const start = (await sessionStart(root, "startup")).hookSpecificOutput!.additionalContext!;
    expect(start).toContain("Your memory (non-canonical");
    expect(start).toContain("- commitment review/888\n- decision apps/layout");
    expect(start).not.toContain("Keep one command per module");

    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext).toContain(
      "decision apps/layout: Keep one command per module under apps.",
    );
    const again = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(again.hookSpecificOutput?.additionalContext ?? "").not.toContain("Keep one command");

    const recorded = await deliveries(root);
    expect(recorded[0]).toMatchObject({
      trigger: "session_start",
      agentId,
      loadedMemory: [
        expect.objectContaining({ form: "subject", anchors: "unknown" }),
        expect.objectContaining({ form: "subject", anchors: "none" }),
      ],
    });
    expect(recorded.some((delivery) => JSON.stringify(delivery).includes("Keep one command"))).toBe(
      false,
    );
    expect(
      recorded.find((delivery) => delivery.trigger === "tool_call" && "loadedMemory" in delivery),
    ).toMatchObject({ loadedMemory: [expect.objectContaining({ form: "text" })] });
  });

  it("names a wait two agents hold after an unfinished hand-off, with its reason", async () => {
    const root = await agentRepository();
    const hired = io(root);
    expect(
      await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value),
      hired.stderr.join(""),
    ).toBe(0);
    const giver = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
    const receiver = agentId;
    // `hand` wrote the receiver's commitment with the giver's wait, and its second write failed:
    // the giver's commitment stays, with no `decision` naming the receiver.
    const wait: AgentMemoryWait = {
      event: "tag_published",
      anchor: { kind: "tag", name: "v9.9.9" },
      fromAgentId: null,
      conversationId: null,
      since: "2026-12-01T10:00:00.000Z",
    };
    const held = (owner: string): AgentMemoryEntry => ({
      schemaVersion: 1,
      agentId: owner,
      workspaceId: here,
      subject: "release/v9.9.9",
      kind: "commitment",
      text: "Publish the release once the tag is pushed.",
      scope: { paths: [], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      waitsOn: wait,
      level: "agent",
      recordedAt: "2026-12-01T10:00:00.000Z",
    });
    const storage = await openKnowledgeStoreStorage(root);
    try {
      for (const owner of [giver, receiver])
        await recordAgentMemory(storage, {
          entry: held(owner),
          checkEvidence: async () => ({ verdict: "verified" }),
        });
    } finally {
      await storage.close();
    }
    vi.stubEnv("LERVO_AGENT_ID", receiver);
    vi.stubEnv("LERVO_CONVERSATION_ID", here);
    const start = (await sessionStart(root, "startup")).hookSpecificOutput!.additionalContext!;
    expect(start).toContain(
      "commitment release/v9.9.9 (waiting on tag_published v9.9.9, unchecked: handoff_incomplete)",
    );
  });

  it("gives the owner's own terminal no memory", async () => {
    const root = await agentRepository();
    vi.stubEnv("LERVO_AGENT_ID", "");
    const start = (await sessionStart(root, "startup")).hookSpecificOutput?.additionalContext ?? "";
    expect(start).not.toContain("Your memory");
    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext ?? "").not.toContain("Keep one command");
  });

  it("recalls on a prompt that names an anchor, and not on one that only shares a word", async () => {
    const root = await agentRepository();
    // A prompt's pull requests are the origin remote's.
    await promisify(execFile)("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/o/r.git",
    ]);
    const recall = (prompt: string) =>
      deliverPromptMemory({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-recall",
        agentId,
        prompt,
        characterLimit: 1500,
        now: new Date(),
      });
    expect(await recall("Did anyone review the schema?")).toBeNull();
    expect(await recall("Where is PR #888 now?")).toContain(
      "commitment review/888: Ask Orin to review the schema pull request.",
    );
    expect(await recall("And PR #888 again?")).toBeNull();
    expect(
      await deliverPromptMemory({
        ...{ evidenceRoot: root, executionRoot: root },
        provider: "claude",
        providerSessionId: "s",
        agentId: null,
        prompt: "pr 888",
        characterLimit: 1500,
        now: new Date(),
      }),
    ).toBeNull();
    const recorded = await deliveries(root);
    expect(recorded.at(-1)).toMatchObject({ trigger: "prompt", selectedRuleIds: [] });
  });

  it("shows and recalls the asking agent's entries, marked non-canonical", async () => {
    const root = await agentRepository();
    const read = async (args: string[]) => {
      const output = io(root);
      expect(
        await runAgentMemoryReadCommand(args, output.value, {
          LERVO_AGENT_ID: agentId,
          CLAUDE_CODE_SESSION_ID: "session-show",
        }),
        output.stderr.join(""),
      ).toBe(0);
      return output.stdout.join("");
    };
    expect(await read(["show"])).toContain("- decision apps/layout");
    expect(await read(["show", "apps/layout"])).toContain(
      "Keep one command per module under apps.",
    );
    const recalled = await read(["recall", "orin", "review"]);
    expect(recalled).toContain("Non-canonical");
    expect(recalled).toContain(`agent_record in ${here}`);
    expect((await deliveries(root)).at(-1)).toMatchObject({ trigger: "recall", adapter: "cli" });
  });
});
