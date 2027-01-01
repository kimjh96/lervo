import { canonicalJson } from "@lervo/event-contract";
import { inOneOrder } from "@lervo/name-order-contract";

import { roleSha256 } from "./integrity.js";
import type { ResolvedRoleContract, RoleContractError } from "./types.js";

const MAXIMUM_REGISTRIES = 16;

/** One repository role file: its parsed source, or the reason that role alone cannot resolve. */
export type RoleSourceEntry = { path: string } & (
  { source: unknown } | { invalid: RoleContractError }
);

/**
 * The resolved registry: every contract that resolves, and the reason each repository role that
 * does not resolve failed. One invalid role file fails only its own role and the roles built on it
 * (ADR-0848).
 */
export interface RoleRegistry {
  contracts: ResolvedRoleContract[];
  failures: ReadonlyMap<string, RoleContractError>;
}

/**
 * ADR-0491: resolving the role registry builds, validates, and hashes every built-in definition
 * and every repository composition. A resident Node resolved it on each assignment check and spent
 * about a tenth of a core on it. Resolution is a pure function of the exact repository role
 * sources, so results are memoized by their canonical digest and handed out as private clones.
 * Failures are shared: an error keeps its class only uncloned, and no caller changes one.
 */
const registries = new Map<string, RoleRegistry>();

export function memoizedRoleRegistry(
  sources: ReadonlyMap<string, RoleSourceEntry>,
  resolve: () => RoleRegistry,
): RoleRegistry {
  const key = roleSha256(
    canonicalJson(
      [...sources]
        .sort(([left], [right]) => inOneOrder(left, right))
        .map(([roleId, entry]) => [
          roleId,
          entry.path,
          "source" in entry
            ? entry.source
            : { invalid: entry.invalid.code, message: entry.invalid.message },
        ]),
    ),
  );
  let registry = registries.get(key);
  if (registry === undefined) {
    registry = resolve();
    if (registries.size >= MAXIMUM_REGISTRIES)
      registries.delete(registries.keys().next().value as string);
    registries.set(key, registry);
  }
  return {
    contracts: registry.contracts.map((contract) => structuredClone(contract)),
    failures: registry.failures,
  };
}
