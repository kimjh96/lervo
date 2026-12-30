import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { loadProjectManifest, resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  dropWork,
  finishWork,
  handWork,
  ownerWrote,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger, recordWorkCalled } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import { workChangesOf } from "../src/launch-work-changes.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { storeRepository } from "./knowledge-store-fixture.js";

/**
 * pli_98646d07 (1), replayed from 2026-12-03: Yuna gave Juno and Eren a merge freeze in the main
 * conversation while both worked in sub-conversations, and lifted it at 18:17Z by dropping both
 * records. Each sub-conversation session is told at its next tool call, once.
 */
const MAIN = "wsp_91cfa555ef81b6fc173e190f";
const JUNO_RELEASE = "wsp_19a6e682c26ef9766025dee3";
const JUNO_ROLES = "wsp_7e9f275e41f675d2e600843e";
const EREN_ADE = "wsp_711e1041d27ccc2a097a72dc";
const party = (agentId: string, workspaceId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId,
});
const yuna = party("agt_61b8d3f7c926023b7d8e66b6", MAIN);
const JUNO = "agt_388738b43249642ffb233d54";
const EREN = "agt_d4a83712b4cc437eb138faf2";
const ROOT = "pli_7c49a3db29d07986662ac456";
const JUNO_FREEZE = "pli_4b8f36aeaf038cb620c35bce";
const EREN_FREEZE = "pli_c823ce2ffd147a68b77f9177";
const MERGE_NOW = "pli_1839e76dad7f04b0d143d864";

/** Each sub-conversation session, its agent, and the record its turn is for there. */
const sessions = [
  { id: "juno-release", agent: party(JUNO, JUNO_RELEASE), item: "pli_b7cfb5f5ec2c10e2975e8b27" },
  { id: "juno-roles", agent: party(JUNO, JUNO_ROLES), item: "pli_bf8a38e6b6bba83f6990fba9" },
  { id: "eren-ade", agent: party(EREN, EREN_ADE), item: "pli_2470807fde933ba717ae9a3f" },
] as const;

let clock = Date.parse("2026-12-03T17:06:00.000Z");
/** Every change is written a moment after the one before, as the store writes them. */
const tick = () => new Date((clock += 1000)).toISOString();

async function openWritable(root: string): Promise<ProjectStorage> {
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 22,
  });
  return {
    manifest,
    paths,
    writableEventSchemaVersion: 22,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    close: async () => void events.close(),
  } as ProjectStorage;
}

describe("a work change reaches every session of its agent (pli_98646d07)", () => {
  const directories: string[] = [];
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  afterEach(async () => {
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(
      directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
    );
  });

  async function change(
    checkout: string,
    decide: Parameters<typeof moveWork>[1],
    now: string = tick(),
  ) {
    const storage = await openWritable(checkout);
    try {
      const move = moveWork(storage, decide, { now });
      if (!move.ok) throw new Error(move.code);
    } finally {
      await storage.close();
    }
  }

  async function called(checkout: string, itemId: string, sessionId: string) {
    const storage = await openWritable(checkout);
    try {
      recordWorkCalled(
        storage,
        { itemId, revision: 1 },
        { now: tick(), providerSessionDigest: providerSessionDigest("claude", sessionId) },
      );
    } finally {
      await storage.close();
    }
  }

  async function toolCall(checkout: string, sessionId: string): Promise<string> {
    const out: string[] = [];
    await answerKnowledgeHook(
      {
        event: "PreToolUse",
        providerSessionId: sessionId,
        toolName: "Bash",
        toolInput: { command: "ls" },
        toolUseId: null,
        workingDirectory: checkout,
      },
      "claude",
      { cwd: checkout, stdout: (line) => out.push(line) },
      new Date(tick()),
    );
    return out.join("");
  }

  async function launched(sessionId: string, agent: WorkAgent, workChanges?: number) {
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      schemaVersion: 1,
      workspaceId: agent.workspaceId,
      sessionId,
      provider: "claude",
      projectId: "prj_store_fixture",
      branch: "main",
      conversationMode: "native",
      argumentDigest: `sha256:${"0".repeat(64)}`,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: tick(),
      agentId: agent.agentId,
      ...(workChanges === undefined ? {} : { workChanges }),
    });
  }

  /** The records as they stood at 18:17Z, before Yuna lifted the freeze. */
  async function frozen(): Promise<string> {
    const state = await mkdtemp(resolve(tmpdir(), "lervo-work-elsewhere-state-"));
    directories.push(state);
    process.env.LERVO_USER_STATE_DIRECTORY = state;
    const checkout = await storeRepository(directories);
    for (const { id, agent } of sessions) await launched(id, agent);
    await change(checkout, (ledger) =>
      ownerWrote(ledger, {
        agent: yuna,
        itemId: ROOT,
        title: "The owner's message",
        startsTurn: true,
        now: tick(),
      }),
    );
    const give = (itemId: string, to: WorkAgent, title: string) =>
      change(checkout, (ledger) =>
        assignWork(ledger, {
          itemId,
          by: yuna,
          to,
          parentId: ROOT,
          title,
          doneWhen: "Yuna says it is over",
          after: [],
          now: tick(),
        }),
      );
    await give(JUNO_FREEZE, party(JUNO, MAIN), "Merge freeze on main until the release is tagged");
    await give(EREN_FREEZE, party(EREN, MAIN), "Merge freeze on main until the release is tagged");
    for (const { id, agent, item } of sessions) {
      await give(item, agent, `Work in ${agent.workspaceId}`);
      await called(checkout, item, id);
    }
    // Each session's first tool call hears the freeze its agent was given in the main
    // conversation after the session was launched, once.
    for (const { id, agent } of sessions) {
      const freeze = agent.agentId === JUNO ? JUNO_FREEZE : EREN_FREEZE;
      expect(await toolCall(checkout, id)).toContain(
        `${freeze} \\"Merge freeze on main until the release is tagged\\" (in ${MAIN}): it waits for you there`,
      );
      expect(await toolCall(checkout, id)).not.toContain("freeze");
    }
    return checkout;
  }

  it("tells Juno's two sub-conversations and Eren's that the freeze was lifted, once", async () => {
    const checkout = await frozen();
    await change(checkout, (ledger) =>
      dropWork(ledger, { itemId: JUNO_FREEZE, by: yuna, aside: false }),
    );
    await change(checkout, (ledger) =>
      dropWork(ledger, { itemId: EREN_FREEZE, by: yuna, aside: false }),
    );
    for (const { id, agent } of sessions) {
      const freeze = agent.agentId === JUNO ? JUNO_FREEZE : EREN_FREEZE;
      const other = agent.agentId === JUNO ? EREN_FREEZE : JUNO_FREEZE;
      const told = await toolCall(checkout, id);
      expect(told).toContain("Lervo work of yours changed:");
      expect(told).toContain(
        `${freeze} \\"Merge freeze on main until the release is tagged\\" (in ${MAIN}): ${yuna.agentId} dropped it; stop working on it.`,
      );
      // Another agent's record is not this one's.
      expect(told).not.toContain(other);
      // Told once.
      expect(await toolCall(checkout, id)).not.toContain(freeze);
    }
  });

  it("tells Juno's sessions that new work waits for Juno in the main conversation", async () => {
    const checkout = await frozen();
    await change(checkout, (ledger) =>
      assignWork(ledger, {
        itemId: MERGE_NOW,
        by: yuna,
        to: party(JUNO, MAIN),
        parentId: ROOT,
        title: "Merge now: the freeze ended at 18:17Z",
        doneWhen: "The approved pull requests are merged",
        after: [],
        now: tick(),
      }),
    );
    for (const { id, agent } of sessions) {
      const told = await toolCall(checkout, id);
      if (agent.agentId === JUNO)
        expect(told).toContain(
          `${MERGE_NOW} \\"Merge now: the freeze ended at 18:17Z\\" (in ${MAIN}): it waits for you there; Lervo starts it there.`,
        );
      else expect(told).not.toContain(MERGE_NOW);
    }
  });

  it("tells nothing of an accepted result, nor a session launched after the change", async () => {
    const checkout = await frozen();
    const [release] = sessions;
    // Juno gives the result of the release work and Yuna takes it: nothing new for Juno.
    await change(checkout, (ledger) =>
      finishWork(ledger, {
        itemId: release.item,
        by: release.agent,
        turnItemId: release.item,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: tick(),
      }),
    );
    await change(checkout, (ledger) =>
      finishWork(ledger, {
        itemId: release.item,
        by: yuna,
        turnItemId: ROOT,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: tick(),
      }),
    );
    expect(await toolCall(checkout, "juno-roles")).not.toContain(release.item);
    // A session launched after a change is not told of it.
    await change(checkout, (ledger) =>
      dropWork(ledger, { itemId: JUNO_FREEZE, by: yuna, aside: false }),
    );
    await launched("juno-new", party(JUNO, JUNO_ROLES));
    expect(await toolCall(checkout, "juno-new")).not.toContain(JUNO_FREEZE);
  });

  // pli_5e788ca3: a turn that works on a call it was told midway is for another record, so only
  // these lines can tell it that the work went on to somebody else.
  it("tells a running turn that work it was given midway was handed to another agent, once", async () => {
    const checkout = await frozen();
    const [release] = sessions;
    const eren = party(EREN, MAIN);
    await change(checkout, (ledger) =>
      assignWork(ledger, {
        itemId: MERGE_NOW,
        by: yuna,
        to: release.agent,
        parentId: ROOT,
        title: "Review the release",
        doneWhen: "A verdict is given",
        after: [],
        now: tick(),
      }),
    );
    await toolCall(checkout, release.id);
    await change(checkout, (ledger) => handWork(ledger, { itemId: MERGE_NOW, by: yuna, to: eren }));
    expect(await toolCall(checkout, release.id)).toContain(
      `${MERGE_NOW} \\"Review the release\\" (in ${MAIN}): ${yuna.agentId} handed it to ${EREN}; leave it to them.`,
    );
    expect(await toolCall(checkout, release.id)).not.toContain(MERGE_NOW);
    // Eren, who has it now, hears that it waits, never that it was handed away.
    const told = await toolCall(checkout, "eren-ade");
    expect(told).toContain(`${MERGE_NOW} \\"Review the release\\" (in ${MAIN}): it waits for you`);
    expect(told).not.toContain("handed it");
  });

  // Bora, #1075: the lift came after Juno's session was launched but before its first tool call.
  it("tells a session of a change made before its first tool call", async () => {
    const checkout = await frozen();
    await launched("juno-late", party(JUNO, JUNO_ROLES));
    await change(checkout, (ledger) =>
      dropWork(ledger, { itemId: JUNO_FREEZE, by: yuna, aside: false }),
    );
    expect(await toolCall(checkout, "juno-late")).toContain(
      `${JUNO_FREEZE} \\"Merge freeze on main until the release is tagged\\" (in ${MAIN}): ${yuna.agentId} dropped it; stop working on it.`,
    );
    expect(await toolCall(checkout, "juno-late")).not.toContain(JUNO_FREEZE);
  });

  // pli_e0cb9916 (Bora, #1075): a change whose writer read the clock before the launch, stored
  // after the launch but before the session's first tool call, is told by the launch's count.
  it("tells a change stamped before the launch and stored after it", async () => {
    const checkout = await frozen();
    const count = await workChangesOf(checkout);
    const storage = await openWritable(checkout);
    try {
      expect(count).toBe(readWorkLedger(storage).changes);
    } finally {
      await storage.close();
    }
    await launched("juno-gap", party(JUNO, JUNO_ROLES), count!);
    const before = "2026-12-03T17:00:00.000Z";
    await change(
      checkout,
      (ledger) => dropWork(ledger, { itemId: JUNO_FREEZE, by: yuna, aside: false }),
      before,
    );
    expect(await toolCall(checkout, "juno-gap")).toContain(
      `${JUNO_FREEZE} \\"Merge freeze on main until the release is tagged\\" (in ${MAIN}): ${yuna.agentId} dropped it; stop working on it.`,
    );
    expect(await toolCall(checkout, "juno-gap")).not.toContain(JUNO_FREEZE);
  });
});
