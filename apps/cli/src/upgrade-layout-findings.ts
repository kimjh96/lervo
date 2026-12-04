import type {
  RepositoryLayoutCapacityFinding,
  RepositoryLayoutHeldRegistryItem,
  RepositoryLayoutMigrationPlan,
} from "@lervo/repository-knowledge";

import { MAXIMUM_LAYOUT_CAPACITY_ITEMS } from "./layout-capacity-lines.js";
import { MAXIMUM_REGISTRY_HOLD_ITEMS } from "./registry-hold-lines.js";

/**
 * The layout plan's non-gating findings the upgrade's knowledge stage reports, each bounded with
 * its full count: directories over capacity (ADR-0583) and registry files held one by one instead
 * of failing the stage (owner rule rule_71ba2fb3).
 */
export function upgradeLayoutFindings(plan: RepositoryLayoutMigrationPlan | null): {
  layoutCapacity?: RepositoryLayoutCapacityFinding[];
  layoutCapacityCount?: number;
  heldRegistryItems?: RepositoryLayoutHeldRegistryItem[];
  heldRegistryItemCount?: number;
} {
  const capacity = plan?.layoutCapacity ?? [];
  const held = plan?.heldRegistryItems ?? [];
  return {
    ...(capacity.length === 0
      ? {}
      : {
          layoutCapacity: capacity.slice(0, MAXIMUM_LAYOUT_CAPACITY_ITEMS),
          layoutCapacityCount: capacity.length,
        }),
    ...(held.length === 0
      ? {}
      : {
          heldRegistryItems: held.slice(0, MAXIMUM_REGISTRY_HOLD_ITEMS),
          heldRegistryItemCount: held.length,
        }),
  };
}
