import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  findOwnerTurns,
  listQueuedInstructionCaptures,
  readLongOwnerTurns,
  readUnreadTerminalTexts,
} from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireOwnerTerminal } from "../src/agent-memory-caller.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import {
  heldOwnerWordsOf,
  heldOwnerWordsPath,
  readDroppedOwnerWords,
} from "../src/owner-words-held.js";
import { instructionCaptureAttentionItems } from "../src/instruction-capture-attention.js";
import { readInstructionCaptureAttention } from "../src/instruction-capture-attention-read.js";
import { keepOwnerWords, settleOwnerWords } from "../src/owner-words.js";
import { countTerminalText } from "../src/terminal-instruction-capture.js";

// ADR-0693 decision 2: which owner turns are addressed to an agent, from its launch record.
const roots: string[] = [];
let state = "";
const agentId = `agt_${"a".repeat(24)}`;
const session = "0f8a2c1e-9b7d-4e3f-8a6b-0000000000aa";
beforeEach(async () => {
  state = await mkdtemp(resolve(tmpdir(), "lervo-capture-agent-state-"));
  roots.push(state);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-capture-agent-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_captureagent01" }));
  return root;
}

async function launch(conversationMode: "native" | "cli" = "native"): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(process.env), {
    schemaVersion: 1,
    workspaceId: `wsp_${"d".repeat(24)}`,
    sessionId: session,
    provider: "claude",
    projectId: "prj_captureagent01",
    branch: "lervo/capture",
    conversationMode,
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    agentId,
  });
}

const terminal = async (root: string) => {
  await countTerminalText({
    root,
    provider: "claude",
    providerSessionId: session,
    workspaceBinding: null,
    now: new Date(),
  });
  return (await readUnreadTerminalTexts(root, new Date()))?.count ?? 0;
};

describe("the owner's words in an agent's session (ADR-0693 decision 2, ADR-0700)", () => {
  const number = `msg_${"a".repeat(24)}`;
  async function registered() {
    const root = await repository();
    await registerRepository({
      registryPath: defaultRepositoryRegistryPath(),
      repositoryRoot: root,
    });
    await launch();
    return root;
  }
  const words = async (text: string, question: string | null = null, messageId = number) => {
    await keepOwnerWords({ sessionId: session, messageId, text, question });
    await settleOwnerWords({ messageId, outcome: "written" });
  };

  it("are what the app numbered, and are addressed to that agent", async () => {
    const root = await registered();
    await words("Ask me before you merge anything.");
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({
        ownerTurn: "Ask me before you merge anything.",
        addressedAgentId: agentId,
        messageId: number,
      }),
    ]);
    // An agent that records an owner rule quotes them, and only words the app numbered.
    expect(await findOwnerTurns(root, ["Ask me before you merge anything."], new Date())).toEqual([
      expect.objectContaining({ turn: "Ask me before you merge anything." }),
    ]);
  });

  it("keep the question with the answer the owner chose", async () => {
    const root = await registered();
    await words("Keep both", "May I delete the old folder?");
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({
        ownerTurn: "Keep both",
        precedingAgentTurn: "May I delete the old folder?",
      }),
    ]);
  });

  it("are neither read nor counted without a number in the app's own sessions", async () => {
    const root = await registered();
    expect(await terminal(root)).toBe(0);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it("are not read from a terminal conversation, only counted", async () => {
    const root = await registered();
    await launch("cli");
    expect(await terminal(root)).toBe(1);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it("are a candidate only once the app says their agent got them", async () => {
    const root = await registered();
    const [first, second, third] = [
      `msg_${"a".repeat(24)}`,
      `msg_${"b".repeat(24)}`,
      `msg_${"c".repeat(24)}`,
    ];
    for (const [messageId, text] of [
      [first, "Never push without asking."],
      [second, "Keep both hosts."],
      [third, "Ask me first."],
    ] as const)
      await keepOwnerWords({ sessionId: session, messageId, text, question: null });
    // Nothing waits in the queue for the knowledge cycle to read while nobody knows.
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    await settleOwnerWords({ messageId: first, outcome: "returned" });
    await settleOwnerWords({ messageId: second, outcome: "written" });
    await settleOwnerWords({ messageId: second, outcome: "written" });
    const queued = await listQueuedInstructionCaptures(root);
    expect(queued.map(({ ownerTurn }) => ownerTurn)).toEqual(["Keep both hosts."]);
    // Settled words are held no more; the third still waits for its report.
    for (const [messageId, held] of [
      [first, false],
      [second, false],
      [third, true],
    ] as const)
      expect((await heldOwnerWordsOf(heldOwnerWordsPath(), messageId)) !== null).toBe(held);
    // A message settled as given that this core never held queues nothing.
    await settleOwnerWords({ messageId: `msg_${"d".repeat(24)}`, outcome: "written" });
    await settleOwnerWords({ messageId: first, outcome: "written" });
    expect(await listQueuedInstructionCaptures(root)).toHaveLength(1);
  });

  it("follow what the app said before they were held, as when holding outlasts its wait", async () => {
    const root = await registered();
    const [given, returned] = [`msg_${"a".repeat(24)}`, `msg_${"b".repeat(24)}`];
    await settleOwnerWords({ messageId: given, outcome: "written" });
    await settleOwnerWords({ messageId: returned, outcome: "returned" });
    for (const [messageId, text] of [
      [given, "Never push without asking."],
      [returned, "Keep both hosts."],
    ] as const)
      await keepOwnerWords({ sessionId: session, messageId, text, question: null });
    const queued = await listQueuedInstructionCaptures(root);
    expect(queued.map(({ ownerTurn }) => ownerTurn)).toEqual(["Never push without asking."]);
    // Neither waits to be given up later.
    for (const messageId of [given, returned])
      expect(await heldOwnerWordsOf(heldOwnerWordsPath(), messageId)).toBeNull();
    // The app's word is used once: the same number told again waits for a report of its own.
    await keepOwnerWords({ sessionId: session, messageId: given, text: "Again.", question: null });
    expect(await heldOwnerWordsOf(heldOwnerWordsPath(), given)).not.toBeNull();
  });

  it("of which nobody knows whether their agent got them are counted, before or after held", async () => {
    const root = await registered();
    const [after, before] = [`msg_${"a".repeat(24)}`, `msg_${"b".repeat(24)}`];
    await keepOwnerWords({ sessionId: session, messageId: after, text: "One.", question: null });
    await settleOwnerWords({ messageId: after, outcome: "unknown" });
    await settleOwnerWords({ messageId: before, outcome: "unknown" });
    await keepOwnerWords({ sessionId: session, messageId: before, text: "Two.", question: null });
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    for (const messageId of [after, before])
      expect(await heldOwnerWordsOf(heldOwnerWordsPath(), messageId)).toBeNull();
    expect((await readDroppedOwnerWords(root, new Date()))?.count).toBe(2);
  });

  it("are said when the owner pressed Send, and never later than they arrived", async () => {
    const root = await registered();
    const now = new Date();
    const pressed = new Date(now.getTime() - 90_000);
    const [early, future] = [`msg_${"a".repeat(24)}`, `msg_${"b".repeat(24)}`];
    for (const [messageId, text, pressedAtMs] of [
      [early, "Waited in the reply box.", pressed.getTime()],
      [future, "A clock ahead.", now.getTime() + 60_000],
    ] as const) {
      await keepOwnerWords(
        { sessionId: session, messageId, text, question: null, pressedAtMs },
        now,
      );
      await settleOwnerWords({ messageId, outcome: "written" });
    }
    const saidAt = new Map(
      (await listQueuedInstructionCaptures(root)).map(({ messageId, saidAt }) => [
        messageId,
        saidAt,
      ]),
    );
    expect(saidAt.get(early)).toBe(pressed.toISOString());
    expect(saidAt.get(future)).toBe(now.toISOString());
  });

  it("are queued as of the report, so a report later than a day still teaches", async () => {
    const root = await registered();
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    await keepOwnerWords(
      { sessionId: session, messageId: number, text: "Ask me first.", question: null },
      twoDaysAgo,
    );
    await settleOwnerWords({ messageId: number, outcome: "written" });
    const queued = await listQueuedInstructionCaptures(root);
    expect(queued.map(({ ownerTurn }) => ownerTurn)).toEqual(["Ask me first."]);
    // The queue gives up what expired unassessed; a late report must not arrive expired.
    expect(Date.parse(queued[0]!.expiresAt)).toBeGreaterThan(Date.now());
    // The words are the owner's as of when they were said, not of the late report.
    expect(queued[0]!.saidAt).toBe(twoDaysAgo.toISOString());
    const kept = await findOwnerTurns(root, ["Ask me first."], new Date());
    expect(kept?.[0]?.recordedAt).toBe(twoDaysAgo.toISOString());
  });

  it.each([
    ["kept but too long to assess", 21 * 1024, "unassessed"],
    ["too long to keep", 1024 * 1024, "unkept"],
  ] as const)(
    "are counted once, by the queue, when they are %s",
    async (_case, bytes, kind) => {
      const root = await registered();
      await words("x".repeat(bytes));
      expect(await listQueuedInstructionCaptures(root)).toEqual([]);
      expect(await heldOwnerWordsOf(heldOwnerWordsPath(), number)).toBeNull();
      // The agent got them, so they are not among the words Lervo could not place.
      expect(await readDroppedOwnerWords(root, new Date())).toBeNull();
      const long = await readLongOwnerTurns(root, new Date());
      expect(long?.[kind]).toMatchObject({ count: 1, largestBytes: bytes });
      expect(long?.[kind === "unkept" ? "unassessed" : "unkept"]).toBeNull();
    },
  );

  it("are counted for the owner's list when they are given up unqueued", async () => {
    const root = await registered();
    const path = heldOwnerWordsPath();
    const hold = (letter: string, at: Date) =>
      keepOwnerWords(
        {
          sessionId: session,
          messageId: `msg_${letter.repeat(24)}`,
          text: "A rule.",
          question: null,
        },
        at,
        path,
      );
    const now = new Date();
    await hold("a", new Date(now.getTime() - 8 * 24 * 60 * 60_000));
    expect(await readDroppedOwnerWords(root, now, path)).toBeNull();
    // Past seven days the first goes; past 64 held, the oldest go.
    for (let at = 0; at < 66; at += 1)
      await hold(at.toString(16).padStart(2, "0").repeat(12), new Date(now.getTime() + at));
    const dropped = await readDroppedOwnerWords(root, now, path);
    expect(dropped).toEqual({ count: 3, since: expect.any(String) });
    const items = instructionCaptureAttentionItems({
      ...(await readInstructionCaptureAttention(root)),
    }).filter(({ kind }) => kind === "owner_words_dropped");
    expect(items).toEqual([
      expect.objectContaining({
        count: 3,
        requiresUserAction: false,
        instruction:
          "3 of your messages were not used to learn your rules, because Lervo could not tell whether the agent got them. If one of them set a rule that still holds, say it again.",
      }),
    ]);
    // Settled words are no loss, and a day after the last loss the line leaves.
    await settleOwnerWords({ messageId: `msg_${"41".repeat(12)}`, outcome: "returned" }, path);
    expect((await readDroppedOwnerWords(root, now, path))?.count).toBe(3);
    const later = new Date(now.getTime() + 25 * 60 * 60_000);
    expect(await readDroppedOwnerWords(root, later, path)).toBeNull();
  });

  it("are tried once more when they cannot be held, and then it fails", async () => {
    await registered();
    const path = heldOwnerWordsPath();
    await mkdir(path, { recursive: true });
    await expect(words("Ask me first.")).rejects.toThrow();
    await rm(path, { recursive: true });
    await words("Ask me first.");
  });

  it("are tried once more when they cannot be queued, and then it fails", async () => {
    const root = await registered();
    await keepOwnerWords({
      sessionId: session,
      messageId: number,
      text: "Ask me.",
      question: null,
    });
    const directory = resolve(root, ".lervo/state/knowledge/instruction-capture");
    await mkdir(resolve(directory, ".."), { recursive: true });
    await writeFile(directory, "not a directory");
    await expect(settleOwnerWords({ messageId: number, outcome: "written" })).rejects.toThrow();
    await rm(directory);
    // Still held, so the next report of the same message queues them.
    await settleOwnerWords({ messageId: number, outcome: "written" });
    expect(await listQueuedInstructionCaptures(root)).toHaveLength(1);
  });

  it("are nobody's, and let no one act as the owner, when launch records cannot be read", async () => {
    const root = await repository();
    await writeFile(hostedLaunchRecordsPath(process.env), "{ not json");
    expect(await terminal(root)).toBe(0);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    await expect(
      requireOwnerTerminal({ ...process.env, CLAUDE_CODE_SESSION_ID: session, LERVO_AGENT_ID: "" }),
    ).rejects.toMatchObject({ code: "launch_records_unreadable" });
  });
});
