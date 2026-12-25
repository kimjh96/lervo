import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readEffectNotices } from "@lervo/project";
import {
  inspectConvergenceContinuity,
  loadConvergenceDelegation,
  readConvergenceContinuityPolicy,
} from "@lervo/repository-knowledge-runtime";
import { listRegisteredRepositories } from "@lervo/repository-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { knowledgeBackgroundOwner } from "../src/knowledge-background-owner.js";
import { knowledgeContinuityText } from "../src/knowledge-continuity-onboarding-text.js";
import { onboardKnowledgeContinuity } from "../src/knowledge-continuity-onboarding.js";
import { hostResidentCandidates } from "../src/knowledge-host-resident-candidates.js";
import { cutHostUpkeepStart, turnOffHostUpkeep } from "./host-upkeep-fixture.js";

const directories: string[] = [];
let state = "";
let policyPath = "";

async function directory(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), "lervo-continuity-onboarding-")));
  directories.push(path);
  return path;
}

beforeEach(async () => {
  state = join(await directory(), "state");
  await mkdir(state, { mode: 0o700 });
  policyPath = join(state, "knowledge-continuity-policy.json");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  );
});

/** A Lervo project as `lervo init` leaves it before its onboarding. */
async function project(): Promise<string> {
  const root = await directory();
  execFileSync("git", ["-C", root, "init", "--quiet"]);
  const silent = () => undefined;
  expect(await runCli(["init"], { cwd: root, stdout: silent, stderr: silent })).toBe(0);
  return root;
}

const service = () => vi.fn(async () => ({ code: "host_service_installed", installed: true }));
const registered = async () =>
  (await listRegisteredRepositories(join(state, "repositories.json"))).map(
    (entry) => entry.repositoryRoot,
  );

/** Whether the doctor asks for a resident on a host where none runs. */
async function asksForResident(root: string): Promise<boolean> {
  const { findings } = await inspectConvergenceContinuity({
    repositoryRoot: root,
    policyPath,
    residentHost: null,
  });
  return findings.some((finding) => finding.code === "resident_not_running");
}

async function revokePolicy(): Promise<string> {
  await turnOffHostUpkeep();
  return readFile(policyPath, "utf8");
}

describe("background knowledge on a host that never had a policy", () => {
  it("starts for the first project, and the owner's revocation stops it", async () => {
    const root = await project();
    const hostService = service();
    const started = await onboardKnowledgeContinuity({
      repositoryRoot: root,
      register: true,
      hostService,
    });
    expect(started).toMatchObject({
      policy: "adopted",
      registered: true,
      delegation: "active",
      ownerHost: "standalone",
      hostService: { code: "host_service_installed" },
    });
    expect(hostService).toHaveBeenCalledOnce();
    expect(await registered()).toEqual([root]);
    expect([...(await hostResidentCandidates(null)).wanted]).toEqual([[root, "claude"]]);
    expect(await knowledgeBackgroundOwner(root)).toBe("delegation");
    expect(await asksForResident(root)).toBe(true);

    await revokePolicy();
    expect((await loadConvergenceDelegation(root))?.delegation.state).toBe("active");
    expect(await hostResidentCandidates(null)).toMatchObject({
      wanted: new Map(),
      notEnrolled: [root],
    });
    expect(await knowledgeBackgroundOwner(root)).toBeNull();
    expect(await asksForResident(root)).toBe(false);
  }, 60_000);

  it("finds the adopted policy active for the next project", async () => {
    const [first, second] = [await project(), await project()];
    const input = { register: true, hostService: service() };
    await onboardKnowledgeContinuity({ repositoryRoot: first, ...input });
    const policy = await readFile(policyPath, "utf8");
    expect(await onboardKnowledgeContinuity({ repositoryRoot: second, ...input })).toMatchObject({
      policy: "active",
      delegation: "active",
    });
    expect(await readFile(policyPath, "utf8")).toBe(policy);
  }, 60_000);

  it("tells the next project's run of a start that an earlier run was cut before telling", async () => {
    const [first, second] = [await project(), await project()];
    await cutHostUpkeepStart(first);
    const input = { repositoryRoot: second, register: true, hostService: service() };
    expect(await onboardKnowledgeContinuity(input)).toMatchObject({ policy: "adopted" });
    expect(await readEffectNotices(first)).toEqual([
      expect.objectContaining({ effect: "start_knowledge_upkeep" }),
    ]);
    expect(await onboardKnowledgeContinuity(input)).toMatchObject({ policy: "active" });
  }, 60_000);

  it("clears a start left by a run that another policy overtook", async () => {
    const root = await project();
    await cutHostUpkeepStart(root);
    const input = { repositoryRoot: root, register: true, hostService: service() };
    await onboardKnowledgeContinuity(input);
    const overtaken = join(state, "knowledge-continuity-start.kcpol_overtaken.json");
    await writeFile(overtaken, JSON.stringify({ schemaVersion: 1, startedIn: root }));
    expect(await onboardKnowledgeContinuity(input)).toMatchObject({ policy: "active" });
    await expect(readFile(overtaken)).rejects.toThrow("ENOENT");
    expect(await readEffectNotices(root)).toHaveLength(1);
  }, 60_000);

  it("keeps the scope of a delegation the checkout already has", async () => {
    const root = await project();
    const input = { repositoryRoot: root, register: true, hostService: service() };
    await onboardKnowledgeContinuity(input);
    await rm(policyPath);
    await onboardKnowledgeContinuity(input);
    expect(await readConvergenceContinuityPolicy(policyPath)).toMatchObject({
      status: "loaded",
      policy: { authority: { reference: "ADR-0469" } },
    });
  }, 60_000);
});

describe("background knowledge that must not start", () => {
  it("starts nothing where the owner revoked the policy", async () => {
    const root = await project();
    const revoked = await revokePolicy();
    const hostService = service();
    expect(
      await onboardKnowledgeContinuity({ repositoryRoot: root, register: true, hostService }),
    ).toMatchObject({
      policy: "revoked",
      registered: false,
      findings: ["continuity_policy_revoked"],
      hostService: null,
    });
    expect(hostService).not.toHaveBeenCalled();
    expect(await readFile(policyPath, "utf8")).toBe(revoked);
    expect(await loadConvergenceDelegation(root)).toBeNull();
  });

  it("starts nothing beside a policy file it cannot read, and names it", async () => {
    const root = await project();
    await writeFile(policyPath, "{ not a policy", { mode: 0o600 });
    const hostService = service();
    expect(
      await onboardKnowledgeContinuity({ repositoryRoot: root, register: true, hostService }),
    ).toMatchObject({ policy: "invalid", findings: ["continuity_policy_invalid"] });
    expect(hostService).not.toHaveBeenCalled();
    expect(await readFile(policyPath, "utf8")).toBe("{ not a policy");
  });

  it("adopts no policy for a project the host cannot register", async () => {
    const root = await project();
    await writeFile(join(state, "repositories.json"), "{ not a registry", { mode: 0o600 });
    const hostService = service();
    const result = await onboardKnowledgeContinuity({
      repositoryRoot: root,
      register: true,
      hostService,
    });
    expect(result).toMatchObject({
      policy: "absent",
      registered: false,
      findings: ["repository_registry_invalid"],
    });
    expect(hostService).not.toHaveBeenCalled();
    expect(await readConvergenceContinuityPolicy(policyPath)).toEqual({ status: "absent" });
  });

  it("reports a service failure by its code and keeps the seeded delegation", async () => {
    const root = await project();
    const result = await onboardKnowledgeContinuity({
      repositoryRoot: root,
      register: true,
      hostService: async () => {
        throw Object.assign(new Error("The service manager refused."), {
          code: "host_service_refused",
        });
      },
    });
    expect(result).toMatchObject({ policy: "adopted", delegation: "active", hostService: null });
    expect(result.findings).toContain("host_service_refused");
  }, 60_000);
});

describe("the onboarding lines", () => {
  const result = {
    registered: true,
    delegation: "active",
    ownerHost: "standalone",
    findings: [],
    hostService: { code: "host_service_installed", installed: true },
  };

  it("name how to stop upkeep only in the run that started it", () => {
    const adopted = knowledgeContinuityText({ ...result, policy: "adopted" });
    expect(adopted).toContain("service host_service_installed");
    expect(adopted).toContain("renewal-policy revoke");
    expect(knowledgeContinuityText({ ...result, policy: "active" })).not.toContain("revoke");
  });

  it("name each finding", () => {
    expect(
      knowledgeContinuityText({
        ...result,
        policy: "revoked",
        findings: ["continuity_policy_revoked"],
        hostService: null,
      }),
    ).toContain("knowledge findings: continuity_policy_revoked");
  });
});
