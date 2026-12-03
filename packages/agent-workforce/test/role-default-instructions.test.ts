import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  AGENT_DEFAULTS_PATH,
  effectiveAgentInstructions,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  readAgentDefaults,
  rolePersona,
  type AgentInstruction,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(defaults?: unknown): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-defaults-"));
  roots.push(root);
  if (defaults !== undefined) {
    await mkdir(resolve(root, ".lervo"), { recursive: true });
    await writeFile(
      resolve(root, AGENT_DEFAULTS_PATH),
      typeof defaults === "string" ? defaults : JSON.stringify(defaults),
    );
  }
  return root;
}

const ROLE = {
  name: "Core Engineer",
  description: "Builds the Lervo core and CLI, with the full checks before every push.",
};
const REGISTER = { kind: "habit" as const, text: "Answer the owner in plain Korean, in 해요체." };
const owner = (kind: AgentInstruction["kind"], text: string): AgentInstruction => ({
  instructionId: "ain_000000000000000000000000",
  kind,
  text,
  source: { via: "app", messageIds: ["msg_owner_1"], saidAt: "2026-12-04T00:00:00.000Z" },
  addedAt: "2026-12-04T00:00:00.000Z",
});

describe("an agent's default instructions (pli_052e709f)", () => {
  it("gives only the role's persona where the repository sets no defaults", async () => {
    const root = await repository();
    expect(await readAgentDefaults(root)).toEqual([]);
    expect(
      effectiveAgentInstructions(undefined, [
        ...rolePersona(ROLE),
        ...(await readAgentDefaults(root)),
      ]),
    ).toEqual([
      {
        kind: "persona",
        text: "You are the Core Engineer. Builds the Lervo core and CLI, with the full checks before every push.",
        byDefault: true,
      },
    ]);
    expect(rolePersona({})).toEqual([]);
  });

  it("adds the repository's defaults, and reads none from a file that is not exactly right", async () => {
    expect(
      await readAgentDefaults(await repository({ schemaVersion: 1, instructions: [REGISTER] })),
    ).toEqual([REGISTER]);
    for (const wrong of [
      "not json",
      { schemaVersion: 2, instructions: [REGISTER] },
      { schemaVersion: 1, instructions: [{ kind: "mood", text: "x" }] },
      { schemaVersion: 1, instructions: [{ kind: "habit", text: "hidden‮text" }] },
    ])
      expect(await readAgentDefaults(await repository(wrong))).toEqual([]);
  });

  it("lets the owner's instruction of a kind replace the default, and never drops the owner's", () => {
    const persona = owner("persona", "Juno는 차분하고 짧게 말해.");
    expect(effectiveAgentInstructions([persona], [...rolePersona(ROLE), REGISTER])).toEqual([
      { kind: "persona", text: persona.text, byDefault: false },
      { ...REGISTER, byDefault: true },
    ]);
    // When the owner's instructions fill the budget, no default is added.
    const full = owner("focus", "가".repeat(MAXIMUM_AGENT_INSTRUCTION_BYTES / 3));
    expect(effectiveAgentInstructions([full], [...rolePersona(ROLE), REGISTER])).toEqual([
      { kind: "focus", text: full.text, byDefault: false },
    ]);
  });

  it("keeps the repository's defaults when a long role persona would not fit beside them", () => {
    const longRole = { name: "Core Engineer", description: "가".repeat(495) };
    // Valid alone, but too long to fit beside the repository's habit.
    expect(rolePersona(longRole)).toHaveLength(1);
    expect(effectiveAgentInstructions(undefined, rolePersona(longRole))).toHaveLength(1);
    expect(
      effectiveAgentInstructions(undefined, [REGISTER, ...rolePersona(longRole)]).map(
        (item) => item.kind,
      ),
    ).toEqual(["habit"]);
  });
});
