import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { loadProjectManifest, resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  askWork,
  assignWork,
  dropWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  handWork,
  ownerStopped,
  ownerWrote,
  returnWork,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, recordWorkCalled } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { workChangeOf } from "../src/terminal-work-change.js";
import { storeRepository } from "./knowledge-store-fixture.js";

const now = "2026-12-03T04:00:00.000Z";
const room = `wsp_${"e".repeat(24)}`;
const yuna = { kind: "agent", agentId: `agt_${"a".repeat(24)}`, workspaceId: room } as const;
const haru = { kind: "agent", agentId: `agt_${"b".repeat(24)}`, workspaceId: room } as const;
const juno = { kind: "agent", agentId: `agt_${"c".repeat(24)}`, workspaceId: room } as const;
const SESSION = "session-of-haru";
const root = "pli_000000000000000000000001";
const work = "pli_000000000000000000000002";
const session = providerSessionDigest("claude", SESSION);

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Yuna gave Haru work, and Haru's session took the call for it. */
function haruWorks(): WorkLedger {
  let ledger = apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: yuna,
      itemId: root,
      title: "The owner's message",
      startsTurn: true,
      now,
    }),
  );
  ledger = apply(
    ledger,
    assignWork(ledger, {
      itemId: work,
      by: yuna,
      to: haru,
      parentId: root,
      title: "Merge the branch",
      doneWhen: "It is merged",
      after: [],
      now,
    }),
  );
  return foldWorkLedger(
    [
      {
        type: "plan.work.called",
        payload: { itemId: work, revision: 1, providerSessionDigest: session },
      },
    ],
    ledger,
  );
}

describe("a running worker told its work changed (ADR-0700)", () => {
  it("says what somebody else did to the record the turn is for", () => {
    const ledger = haruWorks();
    expect(workChangeOf(ledger, session, haru)).toBeNull();
    const dropped = apply(ledger, dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    expect(workChangeOf(dropped, session, haru)).toEqual({
      itemId: work,
      revision: 2,
      text: `Lervo work changed while you work on it:\n- pli_000000000000000000000002 "Merge the branch": ${yuna.agentId} dropped it; stop working on it.`,
    });
    const aside = apply(ledger, dropWork(ledger, { itemId: work, by: yuna, aside: true }));
    expect(workChangeOf(aside, session, haru)?.text).toContain(
      `${yuna.agentId} put it aside; stop working on it until it comes back.`,
    );
    const stopped = apply(ledger, ownerStopped(ledger, haru));
    expect(workChangeOf(stopped, session, haru)?.text).toContain(
      "the owner stopped it; start nothing more for it.",
    );
  });

  // pli_9659098b (Bora on #1167): Haru may give the result from another conversation; the session
  // whose turn is for the work hears that it is done, named as Haru's own, not as somebody else's.
  it("says that the agent's other session gave the result", () => {
    const ledger = haruWorks();
    const elsewhere = { ...haru, workspaceId: `wsp_${"f".repeat(24)}` } as const;
    const result = { commit: "a".repeat(40), branch: null, verdict: null, messageDigest: null };
    const move = finishWork(ledger, { itemId: work, by: elsewhere, turnItemId: null, result, now });
    expect(workChangeOf(apply(ledger, move), session, haru)?.text).toContain(
      `you gave its result from ${elsewhere.workspaceId}; stop working on it.`,
    );
  });

  // pli_d1c21572: the turn that asked reads the answer with its words, not as plain work.
  it("says the answer to the agent's question with its words", () => {
    const ledger = haruWorks();
    const asked = apply(ledger, askWork(ledger, { itemId: work, by: haru, to: yuna }));
    const answered = apply(asked, returnWork(asked, { itemId: work, by: yuna }));
    const words = new Map([[work, "Merge after #1494.\nThen tag it."]]);
    expect(workChangeOf(answered, session, haru, words)?.text).toBe(
      `Lervo work changed while you work on it:\n- ${work} "Merge the branch": ${yuna.agentId} answered your question:\n  Merge after #1494.\n  Then tag it.`,
    );
    expect(workChangeOf(answered, session, haru)?.text).toContain(
      `${yuna.agentId} answered your question; its words were not kept on this host`,
    );
  });

  it("says nothing of the agent's own change, nor of one that leaves the work with it", () => {
    const ledger = haruWorks();
    // Haru hands it on itself: the turn knows.
    const handed = apply(ledger, handWork(ledger, { itemId: work, by: haru, to: juno }));
    expect(workChangeOf(handed, session, haru)).toBeNull();
    // Haru asks Yuna: the turn knows; only Yuna's answer is said (pli_d1c21572).
    const asked = apply(ledger, askWork(ledger, { itemId: work, by: haru, to: yuna }));
    expect(workChangeOf(asked, session, haru)).toBeNull();
    // Another session's call says nothing to this one.
    const dropped = apply(ledger, dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    expect(workChangeOf(dropped, providerSessionDigest("claude", "other"), haru)).toBeNull();
  });
});

/** The project's store, writing work records as the upgraded repository does. */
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

describe("the pre-tool hook's line of changed work", () => {
  const directories: string[] = [];
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  afterEach(async () => {
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(
      directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
    );
  });

  async function change(checkout: string, decide: Parameters<typeof moveWork>[1]) {
    const storage = await openWritable(checkout);
    try {
      const move = moveWork(storage, decide, { now });
      if (!move.ok) throw new Error(move.code);
    } finally {
      await storage.close();
    }
  }

  it("names the record somebody dropped at the next tool call, once", async () => {
    const state = await mkdtemp(resolve(tmpdir(), "lervo-work-change-state-"));
    directories.push(state);
    process.env.LERVO_USER_STATE_DIRECTORY = state;
    const checkout = await storeRepository(directories);
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      schemaVersion: 1,
      workspaceId: room,
      sessionId: SESSION,
      provider: "claude",
      projectId: "prj_store_fixture",
      branch: "main",
      conversationMode: "native",
      argumentDigest: `sha256:${"0".repeat(64)}`,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: now,
      agentId: haru.agentId,
    });
    await change(checkout, (ledger) =>
      ownerWrote(ledger, {
        agent: yuna,
        itemId: root,
        title: "The owner's message",
        startsTurn: true,
        now,
      }),
    );
    await change(checkout, (ledger) =>
      assignWork(ledger, {
        itemId: work,
        by: yuna,
        to: haru,
        parentId: root,
        title: "Merge the branch",
        doneWhen: "It is merged",
        after: [],
        now,
      }),
    );
    const storage = await openWritable(checkout);
    try {
      recordWorkCalled(
        storage,
        { itemId: work, revision: 1 },
        { now, providerSessionDigest: session },
      );
    } finally {
      await storage.close();
    }
    const toolCall = async () => {
      const out: string[] = [];
      await answerKnowledgeHook(
        {
          event: "PreToolUse",
          providerSessionId: SESSION,
          toolName: "Bash",
          toolInput: { command: "git status" },
          toolUseId: null,
          workingDirectory: checkout,
        },
        "claude",
        { cwd: checkout, stdout: (line) => out.push(line) },
        new Date(now),
      );
      return out.join("");
    };
    const line = `${work} \\"Merge the branch\\": ${yuna.agentId} dropped it; stop working on it.`;
    expect(await toolCall()).not.toContain(work);
    await change(checkout, (ledger) => dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    expect(await toolCall()).toContain(line);
    expect(await toolCall()).not.toContain(work);
  });
});
