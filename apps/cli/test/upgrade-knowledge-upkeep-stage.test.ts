import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readEffectNotices } from "@lervo/project";
import {
  CONVERGENCE_DELEGATION_PATH,
  loadConvergenceDelegation,
  readConvergenceContinuityPolicy,
} from "@lervo/repository-knowledge-runtime";
import { registerRepository } from "@lervo/repository-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hostResidentCandidates } from "../src/knowledge-host-resident-candidates.js";
import { onboardKnowledgeContinuity } from "../src/knowledge-continuity-onboarding.js";
import {
  applyKnowledgeUpkeepStage,
  inspectKnowledgeUpkeepStage,
} from "../src/upgrade-knowledge-upkeep-stage.js";
import { cutHostUpkeepStart, turnOffHostUpkeep } from "./host-upkeep-fixture.js";
import { withIsolatedUpgradeHost } from "./upgrade-host-isolation.js";

// The service stage reaches the account's service manager; what it is asked is observed here.
const service = vi.hoisted(() => ({ inspect: vi.fn(), apply: vi.fn() }));
vi.mock("../src/knowledge-host-service.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-host-service.js")>()),
  inspectHostResidentService: service.inspect,
  applyHostResidentService: service.apply,
}));

const { runCli: runUnisolatedCli } = await import("../src/main.js");
const runCli = withIsolatedUpgradeHost(runUnisolatedCli);

const directories: string[] = [];
let state = "";
let policyPath = "";

async function directory(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), "lervo-upgrade-upkeep-")));
  directories.push(path);
  return path;
}

/** As a host sees it: the service is missing once the policy enrolls a project, else not needed. */
async function hostService() {
  const { wanted } = await hostResidentCandidates(null);
  const missing = wanted.size > 0 && service.apply.mock.calls.length === 0;
  return {
    disposition: missing ? "safe_apply" : "current",
    reason: missing ? "host_service_missing" : "continuity_not_enrolled",
    manager: null,
    serviceIdentity: null,
    action: missing ? "install" : "none",
    definitionHash: null,
    installedDefinitionHash: null,
    configAction: "none",
    configHash: null,
    servedRepositoryCount: wanted.size,
    nodeServedRepositoryCount: 0,
    unmanagedResidentRunning: false,
    blockers: [],
  };
}

beforeEach(async () => {
  state = join(await directory(), "state");
  await mkdir(state, { mode: 0o700 });
  policyPath = join(state, "knowledge-continuity-policy.json");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  service.inspect.mockReset().mockImplementation(hostService);
  service.apply.mockReset().mockResolvedValue({ change: "installed", configCreated: true });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  );
});

/** A project an earlier release registered on a host that never had a policy. */
async function registeredProject(): Promise<string> {
  const root = await directory();
  execFileSync("git", ["-C", root, "init", "--quiet"]);
  await run(root, "init", "--minimal", "--name", "older-project");
  await rm(policyPath, { force: true });
  await rm(join(root, CONVERGENCE_DELEGATION_PATH), { force: true });
  await registerRepository({
    registryPath: join(state, "repositories.json"),
    repositoryRoot: root,
  });
  return root;
}

async function run(root: string, ...args: string[]): Promise<string> {
  const output: string[] = [];
  const write = (message: string) => void output.push(message);
  await runCli(args, { cwd: root, stdout: write, stderr: write });
  return output.join("");
}

describe("lervo upgrade on a host with projects and no knowledge policy", () => {
  it("adopts the default policy, then installs the service for the projects it enrolls", async () => {
    const root = await registeredProject();
    const plan = await run(root, "upgrade");
    expect(plan).toContain("\n  knowledge upkeep: safe_apply (continuity_policy_missing)");
    expect(plan).toContain("\n  host resident service: current (continuity_not_enrolled)");
    expect(await readConvergenceContinuityPolicy(policyPath)).toEqual({ status: "absent" });

    const receipt = await run(root, "upgrade", "--apply");
    expect(receipt).toMatch(/\napplied host stages: knowledge_upkeep, host_service\b/u);
    expect(receipt).toMatch(
      /\nnotice: knowledge_upkeep: Started background knowledge upkeep [^\n]* Undo: lervo knowledge convergence delegation renewal-policy revoke, /u,
    );
    expect(await readConvergenceContinuityPolicy(policyPath)).toMatchObject({
      status: "loaded",
      policy: { state: "active", authority: { reference: "ADR-0939" } },
    });
    expect(service.apply.mock.calls[0]![0]).toMatchObject({ servedRepositoryCount: 1 });
    expect(await readEffectNotices(root)).toEqual(
      expect.arrayContaining([expect.objectContaining({ effect: "start_knowledge_upkeep" })]),
    );

    const adopted = await readFile(policyPath, "utf8");
    expect(await run(root, "upgrade", "--apply")).not.toContain("knowledge_upkeep");
    expect(await readFile(policyPath, "utf8")).toBe(adopted);
  }, 120_000);

  it("adopts it from a repository the owner holds, because the policy is the host's", async () => {
    const root = await registeredProject();
    await run(root, "repository", "hold", "--root", root, "--reason", "later");
    const receipt = await run(root, "upgrade", "--apply");
    expect(receipt).toContain("\napplied: none\n");
    expect(receipt).toMatch(/\napplied host stages: knowledge_upkeep, host_service\b/u);
  }, 120_000);
});

describe("a start that an earlier run was cut before telling", () => {
  const starts = async (root: string) =>
    (await readEffectNotices(root)).filter((notice) => notice.effect === "start_knowledge_upkeep");

  it("is told once by the next upgrade, in the checkout that started it", async () => {
    const root = await registeredProject();
    const first = await directory();
    await cutHostUpkeepStart(first);
    const policy = await readFile(policyPath, "utf8");
    expect(await run(root, "upgrade")).toContain(
      "\n  knowledge upkeep: safe_apply (continuity_start_untold)",
    );
    expect(await starts(first)).toEqual([]);

    expect(await run(root, "upgrade", "--apply")).toMatch(
      /\nnotice: knowledge_upkeep: An earlier run started [^\n]* Undo: lervo knowledge convergence delegation renewal-policy revoke, /u,
    );
    expect(await starts(first)).toHaveLength(1);
    expect(await starts(root)).toEqual([]);
    expect(await readFile(policyPath, "utf8")).toBe(policy);

    expect(await run(root, "upgrade", "--apply")).not.toContain("knowledge_upkeep");
    expect(await starts(first)).toHaveLength(1);
  }, 120_000);

  it("is told in this checkout when the one that started it is gone", async () => {
    const [root, gone] = [await directory(), join(await directory(), "gone")];
    await cutHostUpkeepStart(gone);
    expect(await applyKnowledgeUpkeepStage(root)).toEqual({
      applied: true,
      reason: "continuity_start_untold",
    });
    expect(await starts(root)).toHaveLength(1);
    await expect(access(gone)).rejects.toThrow();
  });

  it("is told in this checkout when the path that started it is no folder", async () => {
    const [root, file] = [await directory(), join(await directory(), "a-file")];
    await writeFile(file, "");
    await cutHostUpkeepStart(file);
    expect(await applyKnowledgeUpkeepStage(root)).toMatchObject({ applied: true });
    expect(await starts(root)).toHaveLength(1);
    expect((await inspectKnowledgeUpkeepStage()).reason).toBe("continuity_policy_active");
  });

  it("stays to be told until a checkout can keep its notice", async () => {
    const [root, file] = [await directory(), join(await directory(), "a-file")];
    await writeFile(file, "");
    await cutHostUpkeepStart(file);
    const untold = { applied: true, reason: "continuity_start_untold" };
    expect(await applyKnowledgeUpkeepStage(file)).toEqual(untold);
    expect(await applyKnowledgeUpkeepStage(root)).toEqual(untold);
    expect(await starts(root)).toHaveLength(1);
    expect((await applyKnowledgeUpkeepStage(root)).applied).toBe(false);
  });

  it("is not told once the owner turned upkeep off", async () => {
    const root = await directory();
    await cutHostUpkeepStart(root);
    await turnOffHostUpkeep();
    expect(await applyKnowledgeUpkeepStage(root)).toEqual({
      applied: false,
      reason: "continuity_policy_revoked",
    });
    expect(await starts(root)).toEqual([]);
  });
});

describe("a registered project whose folder does not resolve", () => {
  it("is named in the plan when it is gone, and does not hold the default policy back", async () => {
    const [away, root] = [await registeredProject(), await registeredProject()];
    await rm(away, { recursive: true });
    expect(await run(root, "upgrade")).toContain(
      `\n  knowledge upkeep: safe_apply (continuity_policy_missing)\n    not looked into, its folder is not there: ${away}\n`,
    );

    await rm(root, { recursive: true });
    expect(await inspectKnowledgeUpkeepStage()).toEqual({
      disposition: "current",
      reason: "registered_projects_unresolved",
      unresolvedRoots: [away, root].sort().map((path) => ({ root: path, code: "ENOENT" })),
    });
  }, 60_000);

  it("is not called gone when something else keeps Lervo out", async () => {
    const [looping, root] = [await registeredProject(), await registeredProject()];
    await rm(looping, { recursive: true });
    await symlink(looping, looping);
    expect(await run(root, "upgrade")).toContain(
      `\n    not looked into, Lervo could not reach its folder (ELOOP): ${looping}\n`,
    );
  }, 60_000);
});

describe("a host whose knowledge policy the upgrade leaves alone", () => {
  const leaves = async (root: string, reason: string) => {
    expect(await inspectKnowledgeUpkeepStage()).toEqual({
      disposition: "current",
      reason,
      unresolvedRoots: [],
    });
    expect(await applyKnowledgeUpkeepStage(root)).toEqual({ applied: false, reason });
  };

  it("keeps a revoked and an unreadable policy file byte for byte", async () => {
    const root = await registeredProject();
    await turnOffHostUpkeep();
    const revoked = await readFile(policyPath, "utf8");
    await leaves(root, "continuity_policy_revoked");
    expect(await run(root, "upgrade", "--apply")).not.toContain("knowledge_upkeep");
    expect(await readFile(policyPath, "utf8")).toBe(revoked);

    await writeFile(policyPath, "{ not a policy", { mode: 0o600 });
    await leaves(root, "continuity_policy_invalid");
    expect(await readFile(policyPath, "utf8")).toBe("{ not a policy");
  }, 120_000);

  it("waits for a first project, and names a registry it cannot read", async () => {
    const root = await directory();
    await leaves(root, "no_registered_project");
    await writeFile(join(state, "repositories.json"), "{ not a registry", { mode: 0o600 });
    await leaves(root, "host_registry_unreadable");
    expect(await readConvergenceContinuityPolicy(policyPath)).toEqual({ status: "absent" });
  });

  it("lets a delegation in force supply the policy, and starts one that ran out again", async () => {
    const root = await directory();
    execFileSync("git", ["-C", root, "init", "--quiet"]);
    await run(root, "init", "--minimal", "--name", "delegated-project");
    await onboardKnowledgeContinuity({
      repositoryRoot: root,
      register: true,
      hostService: async () => ({ code: "host_service_installed", installed: true }),
    });
    const { delegation } = (await loadConvergenceDelegation(root))!;
    await rm(policyPath);
    await leaves(root, "delegation_supplies_policy");
    expect(await inspectKnowledgeUpkeepStage(new Date(delegation.expiresAt))).toEqual({
      disposition: "safe_apply",
      reason: "continuity_policy_missing",
      unresolvedRoots: [],
    });
    await writeFile(join(root, CONVERGENCE_DELEGATION_PATH), "{ not a delegation");
    await leaves(root, "no_project_to_start");
  }, 60_000);
});
