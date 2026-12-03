import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { registerAgent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import type { CliIo } from "../src/types.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function io(root: string, input = "") {
  const out: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdin: async () => input,
    stdout: (line) => out.push(line),
    stderr: () => undefined,
  };
  return { value, out };
}

describe("lervo agent persona (pli_39b90759)", () => {
  it("sets the owner's words from standard input, shows them, and clears them", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-persona-command-"));
    roots.push(root);
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_persona_command" }));
    await (await openProjectStorage(root)).close();
    const agent = await registerAgent({
      repositoryRoot: root,
      roleId: "developer",
      origin: "team",
    });
    const words = "차분하고 짧게 말해요.\n결정은 근거와 함께 말해요.\n";
    const set = io(root, words);
    expect(
      await runAgentCommand(
        [
          "persona",
          "set",
          "--agent",
          agent.agentId,
          "--stdin",
          "--revision",
          `${agent.revision}`,
          "--write",
        ],
        set.value,
      ),
    ).toBe(0);
    const show = io(root);
    expect(await runAgentCommand(["persona", "show", "--agent", agent.agentId], show.value)).toBe(
      0,
    );
    expect(show.out.join("")).toBe("차분하고 짧게 말해요.\n결정은 근거와 함께 말해요.\n");
    const clear = io(root);
    await runAgentCommand(
      [
        "persona",
        "set",
        "--agent",
        agent.agentId,
        "--clear",
        "--revision",
        `${agent.revision + 1}`,
        "--write",
      ],
      clear.value,
    );
    const shown = io(root);
    await runAgentCommand(["persona", "show", "--agent", agent.agentId, "--json"], shown.value);
    expect(JSON.parse(shown.out.join(""))).toMatchObject({ persona: null });
    // Without --write nothing changes.
    await expect(
      runAgentCommand(
        [
          "persona",
          "set",
          "--agent",
          agent.agentId,
          "--stdin",
          "--revision",
          `${agent.revision + 2}`,
        ],
        io(root, words).value,
      ),
    ).rejects.toThrow(/--write/u);
  });
});
