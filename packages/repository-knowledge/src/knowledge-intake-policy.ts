import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { isTransientToolCachePath } from "@lervo/context";
import { parse } from "yaml";

import { defaultRepositoryKnowledgePolicy, validateRepositoryKnowledgePolicy } from "./policy.js";
import type { RepositoryKnowledgePolicy } from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

/**
 * Lervo-owned projections and state. Repository work observation excludes them from the work it
 * checkpoints; knowledge intake treats them as generated (ADR-0457).
 */
export const LERVO_PROJECTION_PREFIXES = [".lervo/generated/", ".lervo/state/", ".lervo/data/"];

/**
 * Generated artifacts that carry no repository knowledge of their own. A `**` prefix matches one
 * or more directories, so every nested pattern also names its root-level form.
 */
export const DEFAULT_GENERATED_INTAKE_PATTERNS = [
  ...LERVO_PROJECTION_PREFIXES.map((prefix) => `${prefix}**`),
  "docs/knowledge/**",
  ".changes/**",
  "release-*.json",
  "**/release-*.json",
  "release-sbom*.json",
  "**/release-sbom*.json",
  "*.lock",
  "**/*.lock",
  "pnpm-lock.yaml",
];

export type KnowledgeIntakeDisposition = "reviewable" | "generated";

/** The one inclusion policy shared by the scanner, the change source, and the change review. */
export interface KnowledgeIntakePolicy {
  /** Patterns the scanner excludes; projects extend them in `.lervo/knowledge/policy.yaml`. */
  readonly scannerExclude: readonly string[];
  /** Patterns a change review records as `generated` instead of reading. */
  readonly generated: readonly string[];
}

/**
 * Whether a path matches one pattern. A path that lacks a literal piece of the pattern cannot, and
 * asking that first spares most paths the expression. A pattern that holds a character the
 * expression reads as more than itself has no such piece, so only the expression answers.
 */
function globMatcher(pattern: string): (path: string) => boolean {
  const expression = globExpression(pattern);
  if (CHARACTERS_THE_EXPRESSION_READS.some((character) => pattern.includes(character)))
    return (path) => expression.test(path);
  const [literal = ""] = pattern.split(/\*+/u).sort((left, right) => right.length - left.length);
  return (path) => path.includes(literal) && expression.test(path);
}

/** `globExpression` leaves `?` as the expression has it, and its mark for `**` is a NUL. */
const CHARACTERS_THE_EXPRESSION_READS = ["?", "\u0000"] as const;

function globExpression(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escaped.replaceAll("**", "\u0000").replaceAll("*", "[^/]*").replaceAll("\u0000", ".*")}$`,
  );
}

/** One reading of `patterns` for many paths; a changed list needs a new one. */
export function compileRepositoryPathPatterns(
  patterns: readonly string[],
): (path: string) => boolean {
  const matchers = patterns.flatMap((pattern) => [
    globMatcher(pattern),
    ...(pattern.endsWith("/**") ? [globMatcher(pattern.slice(0, -3))] : []),
  ]);
  return (path) => matchers.some((matches) => matches(path));
}

/** One observation owns its compiled policy; no file observation or process-wide state is reused. */
export function compileKnowledgeScannerExclusion(
  policy: Pick<RepositoryKnowledgePolicy, "exclude">,
): (path: string) => boolean {
  const excluded = compileRepositoryPathPatterns(policy.exclude);
  return (path) => excluded(path) || isTransientToolCachePath(path);
}

/** True when the scanner leaves the path out of the repository inventory. */
export function knowledgeScannerExcludes(
  path: string,
  policy: Pick<RepositoryKnowledgePolicy, "exclude">,
): boolean {
  return compileKnowledgeScannerExclusion(policy)(path);
}

export function knowledgeIntakePolicy(
  policy: Pick<RepositoryKnowledgePolicy, "exclude"> = defaultRepositoryKnowledgePolicy,
): KnowledgeIntakePolicy {
  return {
    scannerExclude: [...policy.exclude],
    generated: [...new Set([...DEFAULT_GENERATED_INTAKE_PATTERNS, ...policy.exclude])],
  };
}

/** Scanner exclusions are generated for change review too, so both see the same sources. */
export function compileKnowledgeIntakeDisposition(
  intake: KnowledgeIntakePolicy,
): (path: string) => KnowledgeIntakeDisposition {
  const generated = compileRepositoryPathPatterns(intake.generated);
  return (path) => (generated(path) || isTransientToolCachePath(path) ? "generated" : "reviewable");
}

/**
 * Reads the project's policy; a repository without one uses the defaults. An unreadable or invalid
 * policy fails closed rather than widening what reaches a reviewer.
 */
export async function loadKnowledgeIntakePolicy(root: string): Promise<KnowledgeIntakePolicy> {
  let bytes: string;
  try {
    bytes = await readFile(resolve(root, ".lervo/knowledge/policy.yaml"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return knowledgeIntakePolicy();
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The repository knowledge policy cannot be read.",
      undefined,
      { cause: error },
    );
  }
  let value: unknown;
  try {
    value = parse(bytes);
  } catch (error) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The repository knowledge policy is not valid YAML.",
      undefined,
      { cause: error },
    );
  }
  return knowledgeIntakePolicy(validateRepositoryKnowledgePolicy(value));
}
