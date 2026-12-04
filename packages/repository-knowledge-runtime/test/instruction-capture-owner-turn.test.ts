import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { registerAgent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  findOwnerTurns,
  MAXIMUM_OWNER_TURNS,
  OWNER_TURN_RETENTION_MILLISECONDS,
  recordOwnerTurn,
} from "../src/instruction-capture-owner-turn.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-turns-"));
  roots.push(root);
  return root;
}

const start = Date.parse("2026-12-02T10:00:00.000Z");
const at = (milliseconds: number) => new Date(start + milliseconds);
const directory = ".lervo/state/knowledge/instruction-capture/owner-turns";

describe("the owner's recent turns", () => {
  it("finds every quoted sentence, ignoring white space, across turns and oldest first", async () => {
    const root = await repository();
    for (const [index, turn] of ["Keep it\n  short.", "Unrelated.", "Use Korean."].entries())
      await recordOwnerTurn(root, {
        turn,
        precedingAgentTurn: index === 0 ? "A long reply." : null,
        now: at(index),
      });
    expect(await findOwnerTurns(root, ["Use Korean.", "Keep it short."], at(9))).toMatchObject([
      { turn: "Keep it\n  short.", precedingAgentTurn: "A long reply." },
      { turn: "Use Korean." },
    ]);
    expect(await findOwnerTurns(root, ["Use Korean.", "Use English."], at(9))).toBeNull();
    expect(await findOwnerTurns(root, [" "], at(9))).toBeNull();
    expect(await findOwnerTurns(root, [], at(9))).toBeNull();
  });

  it("finds a sentence quoted without the team agent's @name the turn starts with", async () => {
    const root = await repository();
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_owner_turn_names1" }));
    await registerAgent({ repositoryRoot: root, roleId: "developer", displayName: "Yuna" });
    for (const [index, turn] of [
      "@Yuna  첫 문장이에요. 둘째 문장이에요.",
      "@types 패키지는 지워.",
    ].entries())
      await recordOwnerTurn(root, { turn, precedingAgentTurn: null, now: at(index) });
    expect(await findOwnerTurns(root, ["첫 문장이에요."], at(2))).toHaveLength(1);
    // `@types` names no team agent, so it is part of what the owner said.
    expect(await findOwnerTurns(root, ["패키지는 지워."], at(2))).toBeNull();
  });

  it("answers a quote with the newest turn that holds it", async () => {
    const root = await repository();
    await recordOwnerTurn(root, { turn: "Yes.", precedingAgentTurn: "Old plan.", now: at(0) });
    await recordOwnerTurn(root, { turn: "Yes.", precedingAgentTurn: "New plan.", now: at(1) });
    expect(await findOwnerTurns(root, ["Yes."], at(2))).toMatchObject([
      { precedingAgentTurn: "New plan." },
    ]);
  });

  it("keeps the newest turns, each a bounded time, in files only the owner can read", async () => {
    const root = await repository();
    for (let index = 0; index <= MAXIMUM_OWNER_TURNS; index += 1)
      await recordOwnerTurn(root, {
        turn: `Turn ${index}.`,
        precedingAgentTurn: null,
        now: at(index),
      });
    const names = await readdir(resolve(root, directory));
    expect(names).toHaveLength(MAXIMUM_OWNER_TURNS);
    expect((await stat(resolve(root, directory, names[0]!))).mode & 0o777).toBe(0o600);
    expect(await findOwnerTurns(root, ["Turn 0."], at(300))).toBeNull();
    expect(await findOwnerTurns(root, ["Turn 1."], at(300))).toHaveLength(1);
    const later = at(OWNER_TURN_RETENTION_MILLISECONDS + 300);
    expect(await findOwnerTurns(root, ["Turn 256."], later)).toBeNull();
    await recordOwnerTurn(root, { turn: "Later.", precedingAgentTurn: null, now: later });
    expect(await readdir(resolve(root, directory))).toHaveLength(1);
  });
});
