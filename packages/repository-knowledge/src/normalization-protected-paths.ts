import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";

/**
 * Skills and owner rules are instructions an agent acts on, so a prose rewrite can change what it
 * does, and only their own writers change them (ADR-0594). They are never eligible for
 * normalization: never pending, never normalization debt, and an existing normalization record for
 * them is ignored, not regenerated.
 */
export const NORMALIZATION_PROTECTED_ROOTS = [
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  ".agents/skills",
  ".claude/skills",
  ".codex/skills",
] as const;

/**
 * Whether background normalization may rewrite the path, whatever a delegation's roots say. The
 * harvest of a convergence view asks this too, so what it refuses to carry to the store is never
 * chosen for a rewrite.
 */
export function normalizationMayRewrite(path: string): boolean {
  return !NORMALIZATION_PROTECTED_ROOTS.some(
    (root) => path === root || path.startsWith(`${root}/`),
  );
}
