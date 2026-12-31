import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { canonicalJson } from "@lervo/event-contract";
import { inOneOrder } from "@lervo/name-order-contract";

import { assertRoleDefinition } from "./definition.js";
import { roleProfileHash, roleSha256 } from "./integrity.js";
import { defineRole } from "./profile-builder.js";
import {
  composeRepositoryRoleProfile,
  mergeRepositoryRoleChecks,
} from "./repository-role-composition.js";
import {
  getBuiltInRoleDefinition,
  listBuiltInRoleDefinitions,
  type BuiltInRoleId,
} from "./profiles.js";
import { mainCheckoutOf } from "./shared-role-checkout.js";
import {
  fail,
  parseRepositoryRoleSource,
  ROLE_ID,
  type RepositoryRoleSource,
} from "./repository-role-source.js";
import type { ResolvedRoleContract, RoleContractCoordinate } from "./types.js";
import { memoizedRoleRegistry, type RoleRegistry } from "./role-contract-memo.js";
import { RoleContractError } from "./types.js";

export { parseRepositoryRoleSource, type RepositoryRoleSource } from "./repository-role-source.js";

const BUILT_IN_VERSION = "1.0.0";
const MAXIMUM_ROLE_FILES = 256;
const MAXIMUM_ROLE_BYTES = 128 * 1024;
const MAXIMUM_COMPOSITION_DEPTH = 8;
const BUILT_IN_ROLE_IDS: ReadonlySet<string> = new Set(
  listBuiltInRoleDefinitions().map((definition) => definition.profile.roleId),
);

function builtInContract(roleId: BuiltInRoleId): ResolvedRoleContract {
  const definition = getBuiltInRoleDefinition(roleId);
  assertRoleDefinition(definition);
  const material = {
    schemaVersion: 1 as const,
    sourceKind: "built_in" as const,
    roleId,
    version: BUILT_IN_VERSION,
    extends: [],
    definition,
  };
  return { ...material, sourcePath: null, contractHash: roleSha256(canonicalJson(material)) };
}

function customContract(
  source: RepositoryRoleSource,
  bases: ResolvedRoleContract[],
  sourcePath: string,
): ResolvedRoleContract {
  if (
    bases.length > 1 &&
    (source.profile.name === undefined ||
      source.profile.description === undefined ||
      source.profile.outputContract === undefined)
  ) {
    fail(
      "role_profile_invalid",
      "A composed role must explicitly define its name, description, and output contract.",
    );
  }
  const profile = composeRepositoryRoleProfile(source.roleId, bases, source.profile);
  const checks = mergeRepositoryRoleChecks(bases, source.checks);
  const definition = defineRole(profile, checks);
  assertRoleDefinition(definition);
  const ancestry = bases.map(({ roleId, version, contractHash }) => ({
    roleId,
    version,
    contractHash,
  }));
  const material = {
    schemaVersion: 1 as const,
    sourceKind: "repository" as const,
    roleId: source.roleId,
    version: source.version,
    extends: ancestry,
    definition,
  };
  return { ...material, sourcePath, contractHash: roleSha256(canonicalJson(material)) };
}

/**
 * The repository's role sources: its own, and in a linked worktree also the main checkout's that it
 * lacks, since every worktree shares one agent registry. Its own source of a role wins.
 */
type RepositoryRoleEntry = { path: string } & (
  { source: RepositoryRoleSource } | { invalid: RoleContractError }
);

async function repositorySources(
  repositoryRoot: string,
): Promise<Map<string, RepositoryRoleEntry>> {
  const own = await checkoutSources(repositoryRoot);
  const main = await mainCheckoutOf(repositoryRoot);
  if (main === undefined) return own;
  for (const [roleId, entry] of await checkoutSources(main))
    if (!own.has(roleId)) own.set(roleId, entry);
  return own;
}

/**
 * One checkout's role files. A failure of the directory itself fails every role; a failure of one
 * file is recorded against the role that file names, so the rest of the team still resolves.
 */
async function checkoutSources(repositoryRoot: string): Promise<Map<string, RepositoryRoleEntry>> {
  const directory = resolve(repositoryRoot, ".lervo/roles");
  let directoryInfo;
  try {
    directoryInfo = await lstat(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    fail("role_profile_invalid", "The repository role directory could not be inspected.", error);
  }
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink())
    fail("role_profile_invalid", "The repository role path must be a physical directory.");
  const names = (await readdir(directory)).filter((name) => name.endsWith(".json")).sort();
  if (names.length > MAXIMUM_ROLE_FILES)
    fail("role_profile_invalid", "The repository role file limit was exceeded.");
  const result = new Map<string, RepositoryRoleEntry>();
  for (const name of names) {
    const expectedRoleId = basename(name, ".json");
    if (!ROLE_ID.test(expectedRoleId))
      fail("role_profile_invalid", `Repository role filename ${name} is invalid.`);
    if (BUILT_IN_ROLE_IDS.has(expectedRoleId))
      fail("role_profile_invalid", `Repository role ${expectedRoleId} duplicates a built-in role.`);
    const path = `.lervo/roles/${name}`;
    try {
      result.set(expectedRoleId, {
        source: await readRoleSource(resolve(directory, name), name, expectedRoleId),
        path,
      });
    } catch (error) {
      if (!(error instanceof RoleContractError)) throw error;
      result.set(expectedRoleId, { invalid: error, path });
    }
  }
  return result;
}

async function readRoleSource(
  path: string,
  name: string,
  expectedRoleId: string,
): Promise<RepositoryRoleSource> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAXIMUM_ROLE_BYTES)
    fail("role_profile_invalid", `Repository role source ${name} is unsafe.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    fail("role_profile_invalid", `Repository role source ${name} is not valid JSON.`, error);
  }
  return parseRepositoryRoleSource(parsed, expectedRoleId);
}

/**
 * The directories `listRoleContracts` reads a checkout's role sources from: its own, then its main
 * checkout's when it is a linked worktree. A watcher learns from them where a role can change;
 * either may not exist yet.
 */
export async function roleSourceDirectories(repositoryRoot: string): Promise<string[]> {
  const main = await mainCheckoutOf(repositoryRoot);
  return [repositoryRoot, ...(main === undefined ? [] : [main])].map((root) =>
    resolve(root, ".lervo/roles"),
  );
}

/** Every role contract; any role that does not resolve fails the listing with its own reason. */
export async function listRoleContracts(repositoryRoot: string): Promise<ResolvedRoleContract[]> {
  return everyRoleContract(resolveRoleContracts(await repositorySources(repositoryRoot)));
}

/**
 * Resolves the registry as it would be if `overlay` sources were written to `.lervo/roles/`,
 * without writing anything. Callers prove a source reproduces a reviewed contract hash before
 * installing it (ADR-0477).
 */
export async function previewRoleContracts(
  repositoryRoot: string,
  overlay: readonly unknown[],
): Promise<ResolvedRoleContract[]> {
  const sources = await repositorySources(repositoryRoot);
  for (const value of overlay) {
    const source = parseRepositoryRoleSource(value);
    if (BUILT_IN_ROLE_IDS.has(source.roleId))
      fail("role_profile_invalid", `Repository role ${source.roleId} duplicates a built-in role.`);
    sources.set(source.roleId, { source, path: `.lervo/roles/${source.roleId}.json` });
  }
  if (sources.size > MAXIMUM_ROLE_FILES)
    fail("role_profile_invalid", "The repository role file limit was exceeded.");
  return everyRoleContract(resolveRoleContracts(sources));
}

/**
 * Every role that resolves, and the reason each repository role that does not resolve failed
 * (ADR-0848). A listing that shows the team or the roles to hire reads this, so one role file fails
 * only its own role there too; a failure of the role directory itself still fails the read.
 */
export async function readRoleRegistry(repositoryRoot: string): Promise<RoleRegistry> {
  return resolveRoleContracts(await repositorySources(repositoryRoot));
}

function everyRoleContract(registry: RoleRegistry): ResolvedRoleContract[] {
  const [failure] = registry.failures.values();
  if (failure !== undefined) throw failure;
  return registry.contracts;
}

function resolveRoleContracts(sources: Map<string, RepositoryRoleEntry>): RoleRegistry {
  return memoizedRoleRegistry(sources, () => resolveRoleRegistry(sources));
}

function resolveRoleRegistry(sources: Map<string, RepositoryRoleEntry>): RoleRegistry {
  const resolved = new Map<string, ResolvedRoleContract>();
  const failures = new Map<string, RoleContractError>();
  for (const [roleId, entry] of sources)
    if ("invalid" in entry) failures.set(roleId, entry.invalid);
  for (const definition of listBuiltInRoleDefinitions())
    resolved.set(
      definition.profile.roleId,
      builtInContract(definition.profile.roleId as BuiltInRoleId),
    );
  const resolving = new Set<string>();
  const resolveCustom = (roleId: string, depth: number): ResolvedRoleContract => {
    const present = resolved.get(roleId);
    if (present !== undefined) return present;
    const failure = failures.get(roleId);
    if (failure !== undefined) throw failure;
    const entry = sources.get(roleId);
    if (entry === undefined)
      fail(
        "role_not_found",
        `Role ${roleId} does not exist in the built-in or repository registry.`,
      );
    if (depth > MAXIMUM_COMPOSITION_DEPTH || resolving.has(roleId))
      fail("role_profile_invalid", `Role ${roleId} has cyclic or over-deep ancestry.`);
    if ("invalid" in entry) throw entry.invalid;
    resolving.add(roleId);
    try {
      const bases = entry.source.extends.map((reference) => {
        const base = resolveCustom(reference.roleId, depth + 1);
        if (base.version !== reference.version)
          fail(
            "role_contract_stale",
            `Role ${roleId} requires ${reference.roleId}@${reference.version}, but ${base.version} is current.`,
          );
        return base;
      });
      let contract: ResolvedRoleContract;
      try {
        contract = customContract(entry.source, bases, entry.path);
      } catch (error) {
        if (error instanceof RoleContractError) throw error;
        fail(
          "role_profile_invalid",
          `Role ${roleId} could not be resolved into a valid executable contract.`,
          error,
        );
      }
      resolved.set(roleId, contract);
      return contract;
    } finally {
      resolving.delete(roleId);
    }
  };
  for (const roleId of [...sources.keys()].sort()) {
    if (resolved.has(roleId) || failures.has(roleId)) continue;
    try {
      resolveCustom(roleId, 1);
    } catch (error) {
      if (!(error instanceof RoleContractError)) throw error;
      // A role built on one that does not resolve fails with that base's reason.
      failures.set(roleId, error);
    }
  }
  // The memo hands out private clones of these contracts.
  return {
    contracts: [...resolved.values()].sort((left, right) => inOneOrder(left.roleId, right.roleId)),
    failures,
  };
}

/** One role's contract, or the reason that role alone does not resolve. */
function findRoleContract(registry: RoleRegistry, roleId: string): ResolvedRoleContract {
  if (!ROLE_ID.test(roleId) || roleId.length > 100)
    fail("role_not_found", "The requested role ID is invalid.");
  const failure = registry.failures.get(roleId);
  if (failure !== undefined) throw failure;
  const contract = registry.contracts.find((item) => item.roleId === roleId);
  if (contract === undefined)
    fail("role_not_found", `Role ${roleId} does not exist in the built-in or repository registry.`);
  return contract;
}

export async function resolveRoleContract(
  repositoryRoot: string,
  roleId: string,
): Promise<ResolvedRoleContract> {
  if (!ROLE_ID.test(roleId) || roleId.length > 100)
    fail("role_not_found", "The requested role ID is invalid.");
  return findRoleContract(resolveRoleContracts(await repositorySources(repositoryRoot)), roleId);
}

/** Resolves roles against one read of the role sources; resolution matches `resolveRoleContract`. */
export type RoleContractResolver = (roleId: string) => Promise<ResolvedRoleContract>;

/**
 * A resolver for one operation that checks many records against the same roles. The role sources
 * are read on first use and shared by every later resolution; a new operation creates a new
 * resolver and so observes current sources.
 */
export function createRoleContractResolver(repositoryRoot: string): RoleContractResolver {
  let registry: Promise<RoleRegistry> | undefined;
  return async (roleId) => {
    if (!ROLE_ID.test(roleId) || roleId.length > 100)
      fail("role_not_found", "The requested role ID is invalid.");
    // Like `resolveRoleContract`, every resolution hands out a private copy.
    return structuredClone(
      findRoleContract(
        await (registry ??= repositorySources(repositoryRoot).then(resolveRoleContracts)),
        roleId,
      ),
    );
  };
}

export function roleContractCoordinate(contract: ResolvedRoleContract): RoleContractCoordinate {
  return {
    roleId: contract.roleId,
    version: contract.version,
    contractHash: contract.contractHash,
  };
}

export function assertRoleContractBinding(
  contract: ResolvedRoleContract,
  binding: {
    roleId: string;
    roleVersion: string;
    roleContractHash: string;
    roleProfileHash: string;
  },
): void {
  if (
    binding.roleId !== contract.roleId ||
    binding.roleVersion !== contract.version ||
    binding.roleContractHash !== contract.contractHash ||
    binding.roleProfileHash !== roleProfileHash(contract.definition.profile)
  ) {
    fail(
      "role_contract_stale",
      `Role ${binding.roleId} no longer matches its versioned repository contract.`,
    );
  }
}
