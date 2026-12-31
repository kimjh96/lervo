import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  addAgentInstruction,
  listAgents,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  registerAgent,
  replaceAgentInstruction,
  retireAgentInstruction,
} from "../src/index.js";
import { validAgentInstructions } from "../src/agent-instruction-validation.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-instructions-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_agent_instructions",
      now: new Date("2026-12-03T00:00:00.000Z"),
    }),
  );
  return root;
}

const SOURCE = {
  via: "app" as const,
  messageIds: ["msg_owner_1"],
  saidAt: "2026-12-03T00:00:00.000Z",
};

describe("the owner's instructions for one agent (pli_713c2e93)", () => {
  it("adds and retires them with their source, and keeps only a digest in the events", async () => {
    const root = await project();
    const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const events: { payload: Record<string, unknown> }[] = [];
    const recordEvent = (event: unknown) => {
      events.push(event as never);
    };
    const one = await addAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      kind: "persona",
      text: "차분하고 짧게 말해요.",
      source: SOURCE,
      recordEvent,
    });
    const two = await addAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: one.revision,
      kind: "habit",
      text: "커밋 전에 시험을 돌려요.\t(항상)",
      source: SOURCE,
      recordEvent,
    });
    expect(two.instructions?.map((item) => [item.kind, item.text, item.source])).toEqual([
      ["persona", "차분하고 짧게 말해요.", SOURCE],
      ["habit", "커밋 전에 시험을 돌려요.\t(항상)", SOURCE],
    ]);
    expect(events.map((event) => event.payload.changeKind)).toEqual([
      "instruction_added",
      "instruction_added",
    ]);
    expect(events[0]!.payload.instructionSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(events)).not.toContain("차분하고");
    const retired = await retireAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: two.revision,
      instructionId: two.instructions![0]!.instructionId,
      recordEvent,
    });
    expect(retired.instructions?.map((item) => item.kind)).toEqual(["habit"]);
    expect(events.at(-1)!.payload).toMatchObject({
      changeKind: "instruction_retired",
      instructionKind: "persona",
    });
    expect(
      (await listAgents(root)).find((item) => item.agentId === agent.agentId)?.instructions,
    ).toHaveLength(1);
  });

  it("replaces one in a single write, and a refusal leaves the old one", async () => {
    const root = await project();
    const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const of = { repositoryRoot: root, agentId: agent.agentId };
    const old = await addAgentInstruction({
      ...of,
      expectedRevision: agent.revision,
      kind: "focus",
      text: "대표님이 보셔야 끝나요.",
      source: SOURCE,
    });
    const both = await addAgentInstruction({
      ...of,
      expectedRevision: old.revision,
      kind: "habit",
      text: "짧게 말해요.",
      source: SOURCE,
    });
    const [focus, habit] = both.instructions!;
    const events: { payload: Record<string, unknown> }[] = [];
    const replace = (change: object) =>
      replaceAgentInstruction({
        ...of,
        expectedRevision: both.revision,
        instructionId: focus!.instructionId,
        text: "리뷰어가 확인해야 끝나요.",
        source: SOURCE,
        recordEvent: (event) => void events.push(event as never),
        ...change,
      });
    const held = async () =>
      (await listAgents(root)).find((item) => item.agentId === agent.agentId)!.instructions;
    for (const [change, code] of [
      [{ expectedRevision: both.revision - 1 }, "agent_state_conflict"],
      [{ instructionId: "ain_none" }, "agent_invalid"],
      [{ text: " " }, "agent_invalid"],
      [{ text: "가".repeat(MAXIMUM_AGENT_INSTRUCTION_BYTES / 3) }, "agent_instruction_budget"],
    ] as const) {
      await expect(replace(change)).rejects.toMatchObject({ code });
      expect(await held()).toEqual([focus, habit]);
    }
    expect(events).toEqual([]);
    const after = await replace({});
    expect(after.instructions).toEqual([
      {
        ...after.instructions![0]!,
        kind: "focus",
        text: "리뷰어가 확인해야 끝나요.",
        // The old text is kept in the same write, so no moment is without it (ADR-1124).
        replaced: {
          instructionId: focus!.instructionId,
          text: focus!.text,
          source: focus!.source,
          addedAt: focus!.addedAt,
        },
      },
      habit,
    ]);
    expect(after.revision).toBe(both.revision + 1);
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      changeKind: "instruction_replaced",
      instructionId: after.instructions![0]!.instructionId,
      instructionKind: "focus",
      replacedInstructionId: focus!.instructionId,
      replacedInstructionSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(JSON.stringify(events)).not.toContain("끝나요");
  });

  it("keeps the last text a replacement took away, and refuses one it could not read back", async () => {
    const root = await project();
    const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const of = { repositoryRoot: root, agentId: agent.agentId, source: SOURCE };
    let now = await addAgentInstruction({
      ...of,
      expectedRevision: agent.revision,
      kind: "focus",
      text: "one",
    });
    for (const text of ["two", "three"])
      now = await replaceAgentInstruction({
        ...of,
        expectedRevision: now.revision,
        instructionId: now.instructions![0]!.instructionId,
        text,
      });
    const [held] = now.instructions!;
    expect(held).toMatchObject({ text: "three", replaced: { text: "two" } });
    expect(JSON.stringify(now)).not.toContain('"one"');
    expect(validAgentInstructions([held])).toBe(true);
    for (const broken of [
      { replaced: null },
      { replaced: { ...held!.replaced, text: "" } },
      { replaced: { ...held!.replaced, instructionId: "ain_none" } },
      { captureId: "kcap_none" },
    ])
      expect(validAgentInstructions([{ ...held, ...broken }])).toBe(false);
  });

  it("names the captures whose instruction left, each once and the newest 32", async () => {
    const root = await project();
    const capture = (index: number) => `kcap_${index.toString(16).padStart(24, "0")}`;
    let now = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const of = { repositoryRoot: root, agentId: now.agentId, source: SOURCE };
    const add = async (text: string, captureId?: string) =>
      (now = await addAgentInstruction({
        ...of,
        expectedRevision: now.revision,
        kind: "habit",
        text,
        ...(captureId === undefined ? {} : { captureId }),
      }));
    const retire = async () =>
      (now = await retireAgentInstruction({
        ...of,
        expectedRevision: now.revision,
        instructionId: now.instructions![0]!.instructionId,
      }));
    await add("given by a command");
    await retire();
    expect(now).not.toHaveProperty("endedInstructionCaptures");
    await add("kept by a capture", capture(0));
    expect(now).not.toHaveProperty("endedInstructionCaptures");
    now = await replaceAgentInstruction({
      ...of,
      expectedRevision: now.revision,
      instructionId: now.instructions![0]!.instructionId,
      text: "kept by the next one",
      captureId: capture(1),
    });
    expect(now.endedInstructionCaptures).toEqual([capture(0)]);
    await retire();
    // As a CLI that does not know the field would, one comes back and leaves again.
    await add("back again", capture(0));
    await retire();
    expect(now.endedInstructionCaptures).toEqual([capture(0), capture(1)]);
    for (let index = 2; index <= 32; index += 1) {
      await add(`words ${index}`, capture(index));
      await retire();
    }
    expect(now.endedInstructionCaptures).toEqual(
      Array.from({ length: 32 }, (_, index) => capture(index + 1)),
    );
    const [read] = await listAgents(root, { readOnly: true });
    expect(read!.endedInstructionCaptures).toEqual(now.endedInstructionCaptures);
  });

  it("refuses hidden characters, a missing source, a stale revision, and a full budget", async () => {
    const root = await project();
    const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const add = (text: string, expectedRevision = agent.revision, source: unknown = SOURCE) =>
      addAgentInstruction({
        repositoryRoot: root,
        agentId: agent.agentId,
        expectedRevision,
        kind: "focus",
        text,
        source: source as typeof SOURCE,
      });
    for (const text of ["  ", "bell\u0007", "c1\u0085", "bidi‮reversed", "mark‏"])
      await expect(add(text)).rejects.toMatchObject({ code: "agent_invalid" });
    await expect(add("소스 없음", agent.revision, null)).rejects.toMatchObject({
      code: "agent_invalid",
    });
    await expect(add("오래된 revision", agent.revision + 1)).rejects.toMatchObject({
      code: "agent_state_conflict",
    });
    // About 500 Korean characters fill the budget; one byte more is refused.
    const full = await add("가".repeat(MAXIMUM_AGENT_INSTRUCTION_BYTES / 3));
    await expect(add("나", full.revision)).rejects.toMatchObject({
      code: "agent_instruction_budget",
    });
  });
});
