import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createRoleContractResolver,
  listRoleContracts,
  resolveRoleContract,
} from "../src/index.js";

const roots: string[] = [];

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-role-contract-"));
  roots.push(root);
  await mkdir(resolve(root, ".lervo/roles"), { recursive: true });
  return root;
}

async function source(root: string, value: Record<string, unknown>): Promise<void> {
  await writeFile(
    resolve(root, ".lervo/roles", `${String(value.roleId)}.json`),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

const legalResearcher = {
  schemaVersion: 1,
  kind: "lervo_repository_role",
  roleId: "legal-researcher",
  version: "1.2.0",
  extends: [{ roleId: "researcher", version: "1.0.0" }],
  profile: {
    name: "Legal Researcher",
    description: "Specializes the verified researcher contract for legal source analysis.",
    requestTypes: ["legal.research"],
    handoff: {
      allowedRoleIds: ["writer"],
      evidenceLinksRequired: true,
      sharedContextRequired: true,
    },
  },
  checks: [],
};

describe("role contract resolver", () => {
  it("reads the role sources once, matches direct resolution and hands out private copies", async () => {
    const root = await repository();
    await source(root, legalResearcher);
    const resolveRole = createRoleContractResolver(root);
    const first = await resolveRole("legal-researcher");
    expect(first).toEqual(await resolveRoleContract(root, "legal-researcher"));
    expect(await resolveRole("writer")).toEqual(await resolveRoleContract(root, "writer"));
    first.definition.profile.requestTypes.push("mutated");
    await rm(resolve(root, ".lervo/roles/legal-researcher.json"));
    // The resolver keeps the sources it read; a new operation observes the removal.
    expect((await resolveRole("legal-researcher")).definition.profile.requestTypes).not.toContain(
      "mutated",
    );
    await expect(resolveRoleContract(root, "legal-researcher")).rejects.toMatchObject({
      code: "role_not_found",
    });
    await expect(createRoleContractResolver(root)("legal-researcher")).rejects.toMatchObject({
      code: "role_not_found",
    });
  });

  it("rejects an invalid role ID without reading the role sources", async () => {
    const root = await repository();
    await writeFile(resolve(root, ".lervo/roles/broken.json"), "not json");
    const resolveRole = createRoleContractResolver(root);
    await expect(resolveRole("Not A Role")).rejects.toMatchObject({ code: "role_not_found" });
    // A valid ID reads the sources: the broken file fails its own role, not the others (ADR-0848).
    await expect(resolveRole("broken")).rejects.toMatchObject({ code: "role_profile_invalid" });
    await expect(resolveRole("writer")).resolves.toMatchObject({ roleId: "writer" });
  });
});

describe("repository role contracts", () => {
  it("keeps seven built-in templates including CEO and researcher versioned and hash-bound", async () => {
    const root = await repository();
    const contracts = await listRoleContracts(root);
    expect(contracts.map((contract) => contract.roleId)).toEqual([
      "ceo",
      "designer",
      "developer",
      "ideation",
      "marketer",
      "researcher",
      "writer",
    ]);
    expect(contracts.find((contract) => contract.roleId === "researcher")).toMatchObject({
      version: "1.0.0",
      sourceKind: "built_in",
      contractHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    });
  });

  it("specializes a built-in role and returns the same deterministic contract hash", async () => {
    const root = await repository();
    await source(root, {
      schemaVersion: 1,
      kind: "lervo_repository_role",
      roleId: "legal-researcher",
      version: "1.2.0",
      extends: [{ roleId: "researcher", version: "1.0.0" }],
      profile: {
        name: "Legal Researcher",
        description: "Specializes the verified researcher contract for legal source analysis.",
        requestTypes: ["legal.research"],
        handoff: {
          allowedRoleIds: ["writer"],
          evidenceLinksRequired: true,
          sharedContextRequired: true,
        },
      },
      checks: [],
    });
    const first = await resolveRoleContract(root, "legal-researcher");
    const second = await resolveRoleContract(root, "legal-researcher");
    expect(first).toMatchObject({
      roleId: "legal-researcher",
      version: "1.2.0",
      sourceKind: "repository",
      contractHash: second.contractHash,
    });
    expect(first.definition.profile.requestTypes).toContain("research");
    expect(first.definition.profile.requestTypes).toContain("legal.research");
    expect(first.definition.profile.handoff.allowedRoleIds).toContain("writer");
    expect(first.extends).toEqual([
      expect.objectContaining({
        roleId: "researcher",
        version: "1.0.0",
        contractHash: expect.stringMatching(/^sha256:/u),
      }),
    ]);
  });

  it("composes built-in roles with restrictive capabilities and explicit output semantics", async () => {
    const root = await repository();
    await source(root, {
      schemaVersion: 1,
      kind: "lervo_repository_role",
      roleId: "growth-researcher",
      version: "2.0.0",
      extends: [
        { roleId: "researcher", version: "1.0.0" },
        { roleId: "marketer", version: "1.0.0" },
      ],
      profile: {
        name: "Growth Researcher",
        description: "Combines evidence research with bounded marketing analysis.",
        outputContract: {
          artifactKind: "growth_research_brief",
          schemaRef: "lervo-schema://roles/growth-research-brief/v1",
          pathTemplate: ".lervo/generated/growth-research/{runId}.md",
          citationsRequired: true,
          presentation: { audience: "human", locale: "en", writingPolicyId: "writing_en-human" },
        },
      },
      checks: [],
    });
    const contract = await resolveRoleContract(root, "growth-researcher");
    expect(contract.definition.profile.capabilities["network.access"]).toBe("deny");
    expect(contract.definition.profile.capabilities["external.message"]).toBe("deny");
    expect(contract.definition.profile.verification.suiteIds).toEqual([
      "role.marketing.artifact",
      "role.research.artifact",
    ]);
  });

  it("rejects stale ancestry and custom replacement of a built-in role", async () => {
    const root = await repository();
    await source(root, {
      schemaVersion: 1,
      kind: "lervo_repository_role",
      roleId: "stale-researcher",
      version: "1.0.0",
      extends: [{ roleId: "researcher", version: "9.0.0" }],
      profile: {},
      checks: [],
    });
    await expect(resolveRoleContract(root, "stale-researcher")).rejects.toMatchObject({
      code: "role_contract_stale",
    });

    const duplicateRoot = await repository();
    await source(duplicateRoot, {
      schemaVersion: 1,
      kind: "lervo_repository_role",
      roleId: "researcher",
      version: "2.0.0",
      extends: [],
      profile: {},
      checks: [],
    });
    await expect(listRoleContracts(duplicateRoot)).rejects.toMatchObject({
      code: "role_profile_invalid",
    });
  });

  // ADR-0848: one role file that does not resolve fails its own role and the roles built on it.
  it("fails only the role a file cannot resolve, and the roles built on it", async () => {
    const root = await repository();
    await source(root, legalResearcher);
    await source(root, {
      ...legalResearcher,
      roleId: "patent-researcher",
      version: "1.0.0",
      profile: { name: "Patent Researcher", description: "Researches patents." },
      checks: [
        {
          checkId: "patent.unknown",
          category: "a_category_this_release_does_not_know",
          method: "deterministic",
          requirement: "The release names a category a later release reads.",
          verificationSuiteId: null,
          evidenceRequired: true,
        },
      ],
    });
    await source(root, {
      ...legalResearcher,
      roleId: "patent-clerk",
      version: "1.0.0",
      extends: [{ roleId: "patent-researcher", version: "1.0.0" }],
      profile: { name: "Patent Clerk", description: "Files patents." },
    });
    await writeFile(resolve(root, ".lervo/roles/broken-json.json"), "{");

    const resolveRole = createRoleContractResolver(root);
    for (const resolveOne of [(id: string) => resolveRoleContract(root, id), resolveRole]) {
      await expect(resolveOne("legal-researcher")).resolves.toMatchObject({
        roleId: "legal-researcher",
      });
      await expect(resolveOne("developer")).resolves.toMatchObject({ roleId: "developer" });
      await expect(resolveOne("patent-researcher")).rejects.toMatchObject({
        name: "RoleContractError",
        code: "evaluation_bundle_invalid",
      });
      await expect(resolveOne("patent-clerk")).rejects.toMatchObject({
        code: "evaluation_bundle_invalid",
      });
      await expect(resolveOne("broken-json")).rejects.toMatchObject({
        code: "role_profile_invalid",
      });
    }
    // Listing every role still names the first role that does not resolve.
    await expect(listRoleContracts(root)).rejects.toMatchObject({
      code: "role_profile_invalid",
    });
  });
});
