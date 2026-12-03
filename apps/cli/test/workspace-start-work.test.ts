import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { ownerWrote, pendingWorkCalls, sha256 } from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { loadProjectManifest } from "@lervo/project";
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import { describe, expect, it } from "vitest";

import { givesWorkThere } from "../src/workspace-start-work.js";
import {
  caller,
  CONVERSATION,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

const ROOT_ITEM = `pli_${"1".repeat(24)}`;
const THERE = `wsp_${"e".repeat(24)}`;

async function setup(schema: 21 | 22 = 22) {
  const { root, juno, orin } = await repository(schema);
  await registerRepository({
    registryPath: defaultRepositoryRegistryPath(),
    repositoryRoot: root,
  });
  const store = async <T>(read: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return read(storage);
    } finally {
      await storage.close();
    }
  };
  const now = new Date();
  const { projectId } = await loadProjectManifest(root);
  const give = (agentId: string) =>
    givesWorkThere(
      { repository: projectId, agentId, title: "Port it", doneWhen: "It is ported.", now },
      caller(juno),
    );
  /** The owner writes to Juno, which starts Juno's turn. */
  const owner = () =>
    store((storage) =>
      moveWork(
        storage,
        (ledger) =>
          ownerWrote(ledger, {
            agent: { kind: "agent", agentId: juno, workspaceId: CONVERSATION },
            itemId: ROOT_ITEM,
            title: "The owner's message",
            startsTurn: true,
            now: now.toISOString(),
          }),
        {
          now: now.toISOString(),
          providerSessionDigest: sha256(`claude\0${sessionOf(juno)}`),
        },
      ),
    );
  return { juno, orin, store, give, owner, now };
}

describe("the work of a conversation an agent starts (ADR-0700)", () => {
  it("is a record of its lead there, under the turn's work, which calls the lead", async () => {
    const { juno, orin, store, give, owner, now } = await setup();
    await owner();
    const there = await give(orin);
    expect(await store((storage) => readWorkLedger(storage).records.size)).toBe(1);
    await there(THERE);
    const ledger = await store((storage) => readWorkLedger(storage));
    const worker = { kind: "agent", agentId: orin, workspaceId: THERE };
    expect([...ledger.records.values()].at(-1)).toMatchObject({
      title: "Port it",
      doneWhen: "It is ported.",
      requester: { agentId: juno, workspaceId: CONVERSATION },
      worker,
      parentId: ROOT_ITEM,
    });
    expect(pendingWorkCalls(ledger, now.toISOString()).map(({ agent }) => agent)).toEqual([worker]);
  });

  it("may be the starter's own, in the conversation it leads there", async () => {
    const { juno, store, give, owner } = await setup();
    await owner();
    await (
      await give(juno)
    )(THERE);
    const ledger = await store((storage) => readWorkLedger(storage));
    expect([...ledger.records.values()].at(-1)?.worker).toEqual({
      kind: "agent",
      agentId: juno,
      workspaceId: THERE,
    });
  });

  it("is refused before a conversation is made when it could not be given", async () => {
    const without = await setup();
    await expect(without.give(without.orin)).rejects.toMatchObject({ code: "work_no_turn" });
  });

  it("is refused where work records are not active", async () => {
    const { orin, give } = await setup(21);
    await expect(give(orin)).rejects.toMatchObject({ code: "work_inactive" });
  });
});
