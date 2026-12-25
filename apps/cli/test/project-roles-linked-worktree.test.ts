import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { claimAssignment, createAssignment, listAgents } from "@lervo/agent-workforce";
import { resolveRoleContract } from "@lervo/roles";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hireAgent } from "../src/agent-hire.js";
import { runCli } from "../src/main.js";
import { editProjectRole, removeProjectRole } from "../src/project-roles.js";
import { turnOffHostUpkeep } from "./host-upkeep-fixture.js";

const run = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });

async function attempt(cwd: string, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd,
    stdout: (message) => out.push(message),
    stderr: (message) => err.push(message),
  });
  return { code, stdout: out.join(""), stderr: err.join("") };
}

async function cli(cwd: string, args: string[]): Promise<string> {
  const result = await attempt(cwd, args);
  expect(result.code, `${args.join(" ")}: ${result.stderr}`).toBe(0);
  return result.stdout;
}

const learningEngineer = [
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
];

/**
 * A Lervo repository, committed, with two linked worktrees beside it: registered on this host
 * unless `registered` is false, in which case it keeps no event store either.
 */
async function repositoryWithWorktrees(registered = true) {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-role-worktrees-")));
  roots.push(base);
  const state = resolve(base, "state");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  // The owner runs these commands, not an agent session that started the test.
  vi.stubEnv("LERVO_AGENT_ID", "");
  await turnOffHostUpkeep();
  const main = resolve(base, "main");
  await git(base, "init", "-q", "--initial-branch", "main", main);
  await cli(main, ["init", "--name", "role-worktrees"]);
  await git(main, "add", "-A");
  await git(main, "commit", "-q", "-m", "base");
  if (!registered) await rm(resolve(main, ".lervo/data"), { recursive: true, force: true });
  if (registered)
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
    const added = JSON.parse(await cli(first, learningEngineer)) as {
      role: { roleId: string; contractHash: string };
    };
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

  it("writes nothing in the main checkout but the role source", async () => {
    const { main, first } = await repositoryWithWorktrees();
    await cli(first, learningEngineer);
    // Lervo's own local data is ignored by Git; the checkout's files change by one role source.
    const { stdout } = await git(main, "status", "--porcelain", "--untracked-files=all");
    expect(stdout.trim().split("\n")).toEqual(["?? .lervo/roles/learning-engineer.json"]);
  });

  it("refuses a role whose ID the main checkout already holds with other bytes", async () => {
    const { main, first } = await repositoryWithWorktrees();
    // As at 19:35:24 in the axli incident: a source copied into the main checkout by hand.
    const copied = `${JSON.stringify({
      schemaVersion: 1,
      kind: "lervo_repository_role",
      roleId: "learning-engineer",
      version: "1.0.0",
      extends: [{ roleId: "developer", version: "1.0.0" }],
      profile: { name: "Learning Lead", description: "A hand-copied source." },
      checks: [],
    })}\n`;
    await mkdir(resolve(main, ".lervo/roles"), { recursive: true });
    await writeFile(resolve(main, ".lervo/roles/learning-engineer.json"), copied);
    const refused = await attempt(first, [...learningEngineer, "--role", "learning-engineer"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("(role_exists)");
    expect(await readFile(resolve(main, ".lervo/roles/learning-engineer.json"), "utf8")).toBe(
      copied,
    );
    expect(await exists(resolve(first, ".lervo/roles/learning-engineer.json"))).toBe(false);
  });

  it("fails rather than write only the worktree when Lervo records no main checkout", async () => {
    const { main, first } = await repositoryWithWorktrees(false);
    const refused = await attempt(first, learningEngineer);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("(role_checkout_unavailable)");
    expect(await exists(resolve(first, ".lervo/roles/learning-engineer.json"))).toBe(false);
    expect(await exists(resolve(main, ".lervo/roles/learning-engineer.json"))).toBe(false);
  });

  it("lists the whole team in a sibling worktree that holds another version of a role", async () => {
    const { main, first, second } = await repositoryWithWorktrees();
    await cli(main, learningEngineer);
    // The role is committed, so each worktree made from the commit holds its own copy at 1.0.0.
    await git(main, "add", "-A");
    await git(main, "commit", "-q", "-m", "learning engineer");
    await git(first, "merge", "-q", "--ff-only", "main");
    await git(second, "merge", "-q", "--ff-only", "main");
    // Worktree A moves the role to 1.1.0 and hires on it; worktree B's branch still holds 1.0.0.
    await editProjectRole(first, "learning-engineer", { name: "ML Engineer" }, undefined);
    const hire = (roleId: string, displayName: string) =>
      hireAgent(first, { roleId, provider: "claude", displayName, responsibilityPaths: ["*"] });
    const teammate = await hire("developer", "Haru");
    const sena = await hire("learning-engineer", "Sena");
    expect(sena.roleVersion).toBe("1.1.0");

    const listed = JSON.parse(await cli(second, ["agent", "list", "--json"])) as {
      agents: { agentId: string; roleResolution?: { status: string; code: string } }[];
    };
    expect(listed.agents.map((agent) => agent.agentId).sort()).toEqual(
      [teammate.agentId, sena.agentId].sort(),
    );
    expect(listed.agents.find((agent) => agent.agentId === sena.agentId)?.roleResolution).toEqual({
      status: "unresolved",
      code: "role_contract_stale",
    });
    expect(listed.agents.find((agent) => agent.agentId === teammate.agentId)).not.toHaveProperty(
      "roleResolution",
    );
    // Worktree A holds the version Sena is bound to, so she resolves there.
    expect(
      (await listAgents(first)).find((agent) => agent.agentId === sena.agentId),
    ).not.toHaveProperty("roleResolution");

    const work = await createAssignment({
      repositoryRoot: second,
      taskType: "review",
      roleId: "developer",
      acceptanceCriteria: ["Review the change."],
      verificationSuiteIds: ["project.quick"],
      expectedPaths: ["src/change.ts"],
    });
    await expect(
      claimAssignment({
        repositoryRoot: second,
        assignmentId: work.assignmentId,
        agentId: sena.agentId,
        sessionId: "ses_stale_role_claim_01",
      }),
    ).rejects.toMatchObject({ code: "agent_role_unresolved" });
  });
});
