import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  finishWork,
  ownerWrote,
  pendingWorkCalls,
  sha256,
} from "@lervo/repository-knowledge";
import {
  moveWork,
  readOwnerRulePointResults,
  readWorkLedger,
} from "@lervo/repository-knowledge-runtime";
import { loadProjectManifest } from "@lervo/project";
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import { givesWorkThere } from "../src/workspace-start-work.js";
import {
  caller,
  CONVERSATION,
  io,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";
import { KEPT_MESSAGES, noneShown } from "./work-origin-fixture.js";
import { migrateRulesToStore, STORE_COMMAND_RULE_ID } from "./knowledge-store-command-fixture.js";

useSessionFixture();

const ROOT_ITEM = `pli_${"1".repeat(24)}`;
const OWNERS_MESSAGE = `msg_${"1".repeat(24)}`;
const THERE = `wsp_${"e".repeat(24)}`;

async function setup(schema: 21 | 30 = 30) {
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
  const give = (
    agentId: string,
    parentId: string | null = ROOT_ITEM,
    title = "Port it",
    provider?: string,
    from: string | null = OWNERS_MESSAGE,
  ) =>
    givesWorkThere(
      {
        repository: projectId,
        agentId,
        title,
        doneWhen: "It is ported.",
        parentId,
        from: from ?? undefined,
        ...(provider === undefined ? {} : { provider }),
        now,
      },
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
  return { root, juno, orin, store, give, owner, now };
}

describe("the work of a conversation an agent starts (ADR-0700)", () => {
  it("is a record of its lead there, under the starter's record it names, which calls the lead", async () => {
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
      origin: ROOT_ITEM,
    });
    expect(pendingWorkCalls(ledger, now.toISOString()).map(({ agent }) => agent)).toEqual([worker]);
  });

  // ADR-0993: the starter names the owner's message as an assign does, before anything is made.
  it("is refused before a conversation is made when it names no message, or one Lervo does not know", async () => {
    const { orin, store, give, owner } = await setup();
    await owner();
    const unknown = `msg_${"9".repeat(24)}`;
    await expect(give(orin, null, "Port it", undefined, unknown)).rejects.toMatchObject({
      code: "work_origin_unknown",
    });
    // Without a name, the refusal offers the message the parent comes from.
    const unnamed = give(orin, ROOT_ITEM, "Port it", undefined, null);
    await expect(unnamed).rejects.toMatchObject({ code: "work_origin_needed" });
    await expect(unnamed).rejects.toThrow(`${OWNERS_MESSAGE} (what ${ROOT_ITEM} comes from)`);
    expect(await store((storage) => readWorkLedger(storage).records.size)).toBe(1);
    // ADR-1057: none is taken once the messages were shown, those of the turn's record too.
    const unseen = give(orin, null, "Port it", undefined, "none");
    await expect(unseen).rejects.toMatchObject({ code: "work_origin_unseen" });
    const none = await unseen.catch((error: Error) => noneShown(error.message)!);
    expect(await store((storage) => readWorkLedger(storage).records.size)).toBe(1);
    // ADR-1141: the value shown for one work is not taken for another.
    await expect(give(orin, null, "Test it", undefined, none as string)).rejects.toMatchObject({
      code: "work_origin_unseen",
    });
    const given = await give(orin, ROOT_ITEM, "Port it", undefined, none as string);
    expect(await given(THERE)).toBe("");
    const ledger = await store((storage) => readWorkLedger(storage));
    expect([...ledger.records.values()].at(-1)!.origin).toBeUndefined();
  });

  it("tells the starter when none was taken without the owner's kept messages", async () => {
    const { root, orin, give } = await setup();
    const kept = join(root, KEPT_MESSAGES);
    await mkdir(dirname(kept), { recursive: true });
    await writeFile(kept, "not a directory");
    const unseen = give(orin, null, "Port it", undefined, "none");
    await expect(unseen).rejects.toMatchObject({ code: "work_origin_unseen" });
    const none = await unseen.catch((error: Error) => noneShown(error.message)!);
    const given = await give(orin, null, "Port it", undefined, none as string);
    expect(await given(THERE)).toContain("owner_words_unreadable");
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
    await expect(
      without.give(without.orin, ROOT_ITEM, "Port it", undefined, "none"),
    ).rejects.toMatchObject({ code: "work_unknown" });
    await without.owner();
    const there = { kind: "agent", agentId: without.orin, workspaceId: CONVERSATION } as const;
    const orins = `pli_${"2".repeat(24)}`;
    await without.store((storage) =>
      moveWork(
        storage,
        (ledger) =>
          assignWork(ledger, {
            itemId: orins,
            by: there,
            to: there,
            title: "Orin's own",
            doneWhen: "done",
            after: [],
            now: without.now.toISOString(),
          }),
        { now: without.now.toISOString() },
      ),
    );
    await expect(without.give(without.juno, orins)).rejects.toMatchObject({
      code: "work_parent_not_yours",
    });
    expect(await without.store((storage) => readWorkLedger(storage).records.size)).toBe(2);
  });

  it("stands on its own unless it names a parent, so another item's result never blocks the turn's record (case 3)", async () => {
    const { juno, orin, store, give, owner, now } = await setup();
    await owner();
    // In one turn for the owner's record, Juno opens a sub-conversation for a step of that work
    // and one for another item.
    await (
      await give(juno, ROOT_ITEM, "A step of this work")
    )(THERE);
    const elsewhere = `wsp_${"f".repeat(24)}`;
    await (
      await give(juno, null, "Another item's work")
    )(elsewhere);
    const records = [...(await store((storage) => readWorkLedger(storage))).records.values()];
    const step = records.find(({ title }) => title === "A step of this work")!;
    const other = records.find(({ title }) => title === "Another item's work")!;
    expect(step.parentId).toBe(ROOT_ITEM);
    expect(other.parentId).toBeNull();
    // The other item is reviewed on its head, and its lead reports the merge commit.
    const lead = { kind: "agent", agentId: juno, workspaceId: elsewhere } as const;
    const reviewer = { kind: "agent", agentId: orin, workspaceId: CONVERSATION } as const;
    const stepLead = { kind: "agent", agentId: juno, workspaceId: THERE } as const;
    const starter = { kind: "agent", agentId: juno, workspaceId: CONVERSATION } as const;
    const review = `pli_${"3".repeat(24)}`;
    const at = now.toISOString();
    const result = (commit: string | null, verdict: "approve" | null = null) => ({
      commit,
      branch: null,
      verdict,
      messageDigest: null,
    });
    const moves: Parameters<typeof moveWork>[1][] = [
      (ledger) =>
        assignWork(ledger, {
          itemId: review,
          by: lead,
          to: reviewer,
          title: "Review it",
          doneWhen: "A verdict",
          after: [],
          reviews: other.itemId,
          now: at,
        }),
      (ledger) =>
        finishWork(ledger, {
          itemId: review,
          by: reviewer,
          turnItemId: review,
          result: result("a".repeat(40), "approve"),
          now: at,
        }),
      (ledger) =>
        finishWork(ledger, {
          itemId: other.itemId,
          by: lead,
          turnItemId: other.itemId,
          result: result("b".repeat(40)),
          now: at,
        }),
      (ledger) =>
        finishWork(ledger, {
          itemId: step.itemId,
          by: stepLead,
          turnItemId: step.itemId,
          result: result(null),
          now: at,
        }),
      (ledger) =>
        finishWork(ledger, {
          itemId: ROOT_ITEM,
          by: starter,
          turnItemId: ROOT_ITEM,
          result: result(null),
          now: at,
        }),
    ];
    for (const decide of moves)
      await store((storage) =>
        expect(moveWork(storage, decide, { now: at })).toMatchObject({ ok: true }),
      );
    const ledger = await store((storage) => readWorkLedger(storage));
    expect(ledger.records.get(ROOT_ITEM)?.state).toBe("done");
    expect(ledger.records.get(step.itemId)?.state).toBe("done");
    expect(ledger.records.get(other.itemId)).toMatchObject({ state: "open", with: starter });
  });

  it("is refused before a conversation is made when an owner rule denies giving it", async () => {
    const { root, orin, store, give, owner } = await setup();
    await owner();
    const hire = async (provider: string) => {
      const hired = io(root);
      expect(
        await runAgentCommand(
          ["hire", "--role", "developer", "--provider", provider, "--write", "--json"],
          hired.value,
        ),
        hired.stderr.join(""),
      ).toBe(0);
      return (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
    };
    const codex = await hire("codex");
    const claude = await hire("claude");
    await migrateRulesToStore(
      root,
      new Map([
        [STORE_COMMAND_RULE_ID, "# Codex only reviews\n\nCodex is used only for review.\n"],
      ]),
      process.env.LERVO_USER_STATE_DIRECTORY!,
    );
    const set = io(root);
    const point = ["--point", "work_record=deny codex_implementation"];
    expect(
      await runKnowledgeRuleEnforcement(
        ["set", STORE_COMMAND_RULE_ID, ...point, "--evidence", sha256("owner turn")],
        set.value,
        async () => null,
      ),
      set.stderr.join(""),
    ).toBe(0);
    // The lead is given work of its own there, never a review, so Codex may not lead it.
    await expect(give(codex)).rejects.toMatchObject({
      code: "work_rule_refused",
      details: { ruleId: STORE_COMMAND_RULE_ID },
      message: expect.stringContaining(
        "it gives work other than a review to an agent whose provider is codex",
      ),
    });
    expect(await store((storage) => readWorkLedger(storage).records.size)).toBe(1);
    const day = new Date().toISOString().slice(0, 10);
    expect(await readOwnerRulePointResults(root, day)).toMatchObject({
      results: [{ ruleId: STORE_COMMAND_RULE_ID, point: "work_record" }],
    });
    // A conversation started on Codex runs its lead there, whatever the registry says of it.
    await expect(give(claude, ROOT_ITEM, "Port it", "codex")).rejects.toMatchObject({
      code: "work_rule_refused",
      details: { ruleId: STORE_COMMAND_RULE_ID },
      message: expect.stringContaining(
        "it gives work other than a review in a conversation that runs on codex",
      ),
    });
    expect(await store((storage) => readWorkLedger(storage).records.size)).toBe(1);
    expect(
      ((await readOwnerRulePointResults(root, day)) as { results: unknown[] }).results,
    ).toEqual([
      expect.objectContaining({ ruleId: STORE_COMMAND_RULE_ID, point: "work_record" }),
      expect.objectContaining({ ruleId: STORE_COMMAND_RULE_ID, point: "work_record" }),
    ]);
    // On Claude, the default, a Claude agent leads it, and so does Orin, hired as `any`.
    await expect(give(claude, ROOT_ITEM, "Port it", "claude")).resolves.toBeInstanceOf(Function);
    const given = await give(orin);
    const outcomes = async () =>
      (
        (await readOwnerRulePointResults(root, day)) as { results: { outcome: string }[] }
      ).results.map((entry) => entry.outcome);
    // The rule is kept only once the work is written to the conversation made for it.
    expect(await outcomes()).toEqual(["refused", "refused"]);
    expect(await given(`wsp_${"9".repeat(24)}`)).toBe("");
    expect(await outcomes()).toEqual(["refused", "refused", "kept"]);
  });

  it("is refused where work records are not active", async () => {
    const { orin, give } = await setup(21);
    await expect(give(orin)).rejects.toMatchObject({ code: "work_inactive" });
  });
});
