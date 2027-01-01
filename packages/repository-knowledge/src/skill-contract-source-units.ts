import { dirname, resolve } from "node:path";

import { validateSchema, type SkillManifest } from "@lervo/schemas";
import { hashSkillPackage } from "@lervo/skills";

import { inOneOrder } from "@lervo/name-order-contract";
import type { RepositorySource } from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

export const SKILL_CONTRACT_SOURCE_UNIT_ADAPTER = "lervo-skill-contract-v1+skill-schema-v1";

export interface SkillContractUnitDescriptor {
  path: string;
  locator: string;
  title: string;
}

const manifestPath = /^(?:\.agents\/skills)\/[^/]+\/lervo-skill\.json$/u;

/** Whether a file at `path` makes its folder a skill package, which a scan verifies as a whole. */
export function skillManifestPath(path: string): boolean {
  return manifestPath.test(path);
}

function fail(): never {
  throw new RepositoryKnowledgeError(
    "knowledge_unit_extraction_failed",
    "The project skill contract source cannot be verified safely and completely.",
  );
}

export async function extractSkillContractUnitDescriptors(input: {
  repositoryRoot: string;
  budgetSkippedPaths?: readonly string[];
  sources: readonly (RepositorySource & { contentHash: string })[];
  /** A source's text; a manifest is the only source whose text descriptors read. */
  readText: (source: RepositorySource & { contentHash: string }) => Promise<string>;
  /**
   * ADR-0582: each package hash the descriptors rely on. The package reads files the walk never
   * observes, such as Git-ignored or excluded ones, so a scan reuse must hash it again.
   */
  onPackageHashed?: (packageDirectory: string, contentHash: string) => void;
}): Promise<SkillContractUnitDescriptor[]> {
  const byPath = new Map(input.sources.map((source) => [source.path, source]));
  const descriptors: SkillContractUnitDescriptor[] = [];
  for (const source of input.sources.filter(({ path }) => skillManifestPath(path))) {
    const text = await input.readText(source);
    let manifest: SkillManifest;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!validateSchema("skill", parsed).valid) return fail();
      manifest = parsed as SkillManifest;
    } catch {
      return fail();
    }
    if (manifest.source.kind !== "project") return fail();
    const directory = dirname(source.path);
    if (input.budgetSkippedPaths?.some((path) => path.startsWith(`${directory}/`))) continue;
    try {
      const packageDirectory = resolve(input.repositoryRoot, ...directory.split("/"));
      const firstHash = await hashSkillPackage(packageDirectory);
      const secondHash = await hashSkillPackage(packageDirectory);
      if (firstHash !== secondHash || firstHash !== manifest.contentHash) return fail();
      input.onPackageHashed?.(packageDirectory, firstHash);
    } catch {
      return fail();
    }
    const identity = `${manifest.skillId}@${manifest.version}`;
    descriptors.push({
      path: source.path,
      locator: `skill:${identity}/manifest`,
      title: `Skill ${identity} manifest`,
    });
    const instructionsPath = `${directory}/SKILL.md`;
    if (byPath.has(instructionsPath)) {
      descriptors.push({
        path: instructionsPath,
        locator: `skill:${identity}/instructions`,
        title: `Skill ${identity} instructions`,
      });
    }
  }
  return descriptors.sort(
    (left, right) => inOneOrder(left.path, right.path) || inOneOrder(left.locator, right.locator),
  );
}
