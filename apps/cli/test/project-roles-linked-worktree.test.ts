import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { listAgents } from "@lervo/agent-workforce";
import { resolveRoleContract } from "@lervo/roles";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hireAgent } from "../src/agent-hire.js";
import { runCli } from "../src/main.js";
import { editProjectRole, removeProjectRole } from "../src/project-roles.js";

const run = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });

async function cli(cwd: string, args: string[]): Promise<string> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd,
    stdout: (message) => out.push(message),
    stderr: (message) => err.push(message),
  });
  expect(code, `${args.join(" ")}: ${err.join("")}`).toBe(0);
  return out.join("");
}

/** A registered Lervo repository, committed, with two linked worktrees beside it. */
async function repositoryWithWorktrees() {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-role-worktrees-")));
  roots.push(base);
  const state = resolve(base, "state");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  // The owner runs these commands, not an agent session that started the test.
  vi.stubEnv("LERVO_AGENT_ID", "");
  const main = resolve(base, "main");
  await git(base, "init", "-q", "--initial-branch", "main", main);
  await cli(main, ["init", "--name", "role-worktrees"]);
  await git(main, "add", "-A");
  await git(main, "commit", "-q", "-m", "base");
  await cli(main, [
    "repository",
    "register",
    "--root",
    main,
    "--registry",
    resolve(state, "repositories.json"),
    "--write",
    "--json",
  ]);
  const first = resolve(base, "first");
  const second = resolve(base, "second");
  await git(main, "worktree", "add", "-q", "-b", "first", first);
  await git(main, "worktree", "add", "-q", "-b", "second", second);
  return { main, first, second };
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("project roles in a linked worktree (ADR-0674)", () => {
  it("writes a role a worktree adds to the main checkout, where every checkout resolves it", async () => {
    const { main, first, second } = await repositoryWithWorktrees();
    // As in the axli incident: `lervo role add` run in a linked worktree, then a hire there.
    const added = JSON.parse(
      await cli(first, [
        "role",
        "add",
        "--name",
        "Learning Engineer",
        "--description",
        "Builds the learning pipeline.",
        "--from",
        "developer",
        "--write",
        "--json",
      ]),
    ) as { role: { roleId: string; contractHash: string } };
    expect(added.role.roleId).toBe("learning-engineer");
    expect(await exists(resolve(main, ".lervo/roles/learning-engineer.json"))).toBe(true);
    expect(await exists(resolve(first, ".lervo/roles/learning-engineer.json"))).toBe(false);
    for (const root of [main, first, second])
      expect((await resolveRoleContract(root, "learning-engineer")).contractHash).toBe(
        added.role.contractHash,
      );

    const hired = await hireAgent(first, {
      roleId: "learning-engineer",
      provider: "claude",
      displayName: "Sena",
      responsibilityPaths: ["*"],
    });
    // Every checkout reads the shared registry, and the new agent resolves in each of them.
    for (const root of [main, first, second]) {
      const agent = (await listAgents(root)).find(
        (candidate) => candidate.agentId === hired.agentId,
      );
      expect(agent).toMatchObject({ roleId: "learning-engineer" });
      expect(agent).not.toHaveProperty("roleResolution");
    }

    // An edit from a sibling worktree changes the main checkout's source and moves the agent.
    const edited = await editProjectRole(
      second,
      "learning-engineer",
      { name: "ML Engineer" },
      undefined,
    );
    expect(edited.contract.version).toBe("1.1.0");
    expect(await exists(resolve(second, ".lervo/roles/learning-engineer.json"))).toBe(false);
    for (const root of [main, first, second])
      expect(
        (await listAgents(root)).find((candidate) => candidate.agentId === hired.agentId),
      ).toMatchObject({ roleVersion: "1.1.0", roleContractHash: edited.contract.contractHash });
  });

  it("keeps a worktree's own copy in step when it matched the main checkout's", async () => {
    const { main, first, second } = await repositoryWithWorktrees();
    await cli(main, [
      "role",
      "add",
      "--name",
      "Machining",
      "--description",
      "Owns machining feasibility.",
      "--from",
      "developer",
      "--write",
    ]);
    // The role is committed, so a worktree made from the commit holds its own copy.
    await git(main, "add", "-A");
    await git(main, "commit", "-q", "-m", "machining");
    await git(first, "merge", "-q", "--ff-only", "main");
    await git(second, "merge", "-q", "--ff-only", "main");

    await editProjectRole(first, "machining", { description: "Owns toolpath review." }, undefined);
    const mainBytes = await readFile(resolve(main, ".lervo/roles/machining.json"), "utf8");
    expect(mainBytes).toContain("Owns toolpath review.");
    // The worktree that ran the edit follows the main checkout; the sibling keeps its branch's copy.
    expect(await readFile(resolve(first, ".lervo/roles/machining.json"), "utf8")).toBe(mainBytes);
    expect(await readFile(resolve(second, ".lervo/roles/machining.json"), "utf8")).toContain(
      "Owns machining feasibility.",
    );

    await removeProjectRole(first, "machining", undefined);
    expect(await exists(resolve(main, ".lervo/roles/machining.json"))).toBe(false);
    expect(await exists(resolve(first, ".lervo/roles/machining.json"))).toBe(false);
  });
});
