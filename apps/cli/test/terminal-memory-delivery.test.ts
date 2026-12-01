import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { runAgentMemoryReadCommand } from "../src/agent-memory-read-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { readAgentMemory, recordAgentMemory } from "@lervo/repository-knowledge-runtime";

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
      // No check against the owner rules has settled it yet, so it says so (ADR-0693).
      "decision apps/layout (unchecked against owner rules: not_checked_yet): Keep one command per module under apps.",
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

  it("hands over another agent's subject lines when the prompt names what they hold", async () => {
    const root = await agentRepository();
    await promisify(execFile)("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/o/r.git",
    ]);
    const haru = `agt_${"e".repeat(24)}`;
    const text = await deliverPromptMemory({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-haru",
      agentId: haru,
      prompt: "Take over PR #888 from Noel.",
      characterLimit: 1500,
      now: new Date(),
    });
    expect(text).toContain(`- commitment review/888 (agent ${agentId}, agent_record in ${here})`);
    expect(text).not.toContain("Ask Orin to review");
    const usage = io(root);
    expect(await runAgentMemoryReadCommand(["usage", "--json"], usage.value, {})).toBe(0);
    expect(JSON.parse(usage.stdout.join("")).byAgent[agentId]).toMatchObject({ shown: 1 });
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

  it("withholds every version of an item canon holds back, in text and in JSON", async () => {
    const root = await agentRepository();
    const storage = await openKnowledgeStoreStorage(root);
    try {
      const [current] = (await readAgentMemory(storage, agentId)).entries.filter(
        (stored) => stored.entry.subject === "apps/layout",
      );
      // The hold is a new version with the same text; the version before it has none.
      await recordAgentMemory(storage, {
        entry: {
          ...current!.entry,
          heldAgainstCanon: {
            ruleIds: [`rule_${"7".repeat(24)}`],
            ruleSetDigest: `sha256:${"7".repeat(64)}`,
            checkedAt: new Date().toISOString(),
          },
          recordedAt: new Date().toISOString(),
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
    } finally {
      await storage.close();
    }
    const read = async (args: string[]) => {
      const output = io(root);
      expect(
        await runAgentMemoryReadCommand(args, output.value, {
          LERVO_AGENT_ID: agentId,
          CLAUDE_CODE_SESSION_ID: "session-held",
        }),
        output.stderr.join(""),
      ).toBe(0);
      return output.stdout.join("");
    };
    const recalled = await read(["recall", "apps", "layout", "module"]);
    expect(recalled).toContain("its text is withheld");
    expect(recalled).not.toContain("Keep one command per module");
    expect(await read(["recall", "apps", "layout", "module", "--json"])).not.toContain(
      "Keep one command per module",
    );
    expect(await read(["show"])).toContain("- decision apps/layout (held)");
    expect((await deliveries(root)).at(-1)).toMatchObject({
      trigger: "recall",
      loadedMemory: [],
      omittedMemory: expect.arrayContaining([expect.objectContaining({ reason: "against_canon" })]),
    });
  });
});
