// ADR-0743: an enforcement profile as `lervo knowledge rules enforcement set` is given it, for one
// rule on the command line or for many rules in one file, so the same words mean the same point.
import { readFile, stat } from "node:fs/promises";

import {
  KNOWLEDGE_RULE_ENFORCEMENT_POINTS,
  KNOWLEDGE_RULE_UNENFORCED_REASONS,
  type KnowledgeRuleEnforcementPoint,
  type KnowledgeRuleEnforcementPointKind,
  type KnowledgeRuleUnenforcedReason,
} from "@lervo/repository-knowledge";
import type { KnowledgeRuleEnforcementProfileInput } from "@lervo/repository-knowledge-runtime";

/** A profile given wrongly; the command prints its usage with it and stores nothing. */
export class EnforcementUsageError extends Error {}

const POINTS = new Set<string>(KNOWLEDGE_RULE_ENFORCEMENT_POINTS);
const REASONS = new Set<string>(KNOWLEDGE_RULE_UNENFORCED_REASONS);
/** A file of profiles for every rule in force is a few kilobytes. */
const MAXIMUM_PROFILE_FILE_BYTES = 256 * 1024;

export function enforcementPointKind(
  value: string,
  option: string,
): KnowledgeRuleEnforcementPointKind {
  if (!POINTS.has(value))
    throw new EnforcementUsageError(
      `${option} takes one of ${KNOWLEDGE_RULE_ENFORCEMENT_POINTS.join(", ")}, not ${value}.`,
    );
  return value as KnowledgeRuleEnforcementPointKind;
}

/** `--point ci=pnpm ade:check` names the point and its check; `--point turn_words` only the point. */
export function parseEnforcementPoint(value: string): KnowledgeRuleEnforcementPoint {
  const at = value.indexOf("=");
  return at < 0
    ? { point: enforcementPointKind(value, "--point"), check: "" }
    : {
        point: enforcementPointKind(value.slice(0, at), "--point"),
        check: value.slice(at + 1).trim(),
      };
}

/**
 * One rule's points, gaps, and reason, as `--point`, `--no-mechanism`, and `--none` give them, and
 * `--drop-denial` when a denial its profile holds is left out on purpose.
 */
export function enforcementProfile(
  ruleId: string,
  given: {
    point?: readonly string[];
    noMechanism?: readonly string[];
    none?: string;
    dropDenials?: boolean;
  },
): KnowledgeRuleEnforcementProfileInput {
  const points = (given.point ?? []).map(parseEnforcementPoint);
  const noMechanism = (given.noMechanism ?? []).map((value) =>
    enforcementPointKind(value, "--no-mechanism"),
  );
  if (given.none !== undefined && !REASONS.has(given.none))
    throw new EnforcementUsageError(
      `--none takes one of ${KNOWLEDGE_RULE_UNENFORCED_REASONS.join(", ")}.`,
    );
  if ((points.length === 0) === (given.none === undefined))
    throw new EnforcementUsageError(
      `Give rule ${ruleId}'s points with --point, or its reason with --none.`,
    );
  return {
    ruleId,
    points,
    none: (given.none ?? null) as KnowledgeRuleUnenforcedReason | null,
    noMechanism,
    ...(given.dropDenials === true ? { dropDenials: true } : {}),
  };
}

const strings = (value: unknown, field: string, at: string): string[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new EnforcementUsageError(`${at}: ${field} is a list of strings.`);
  return value as string[];
};

/**
 * `--from <file>`: `{ "rules": [{ "ruleId", "points"?, "noMechanism"?, "none"?, "dropDenials"? }] }`, each entry
 * written as the options of one rule. Any entry given wrongly refuses the whole file.
 */
export function parseEnforcementProfiles(text: string): KnowledgeRuleEnforcementProfileInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new EnforcementUsageError("The --from file is not JSON.", { cause: error });
  }
  const rules =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { rules?: unknown }).rules
      : undefined;
  if (!Array.isArray(rules) || rules.length === 0)
    throw new EnforcementUsageError(
      'The --from file holds { "rules": [ ... ] } with one or more rules.',
    );
  return rules.map((entry: unknown, index) => {
    const at = `rules[${index}]`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      throw new EnforcementUsageError(`${at} is not an object.`);
    const { ruleId, points, noMechanism, none, dropDenials, ...rest } = entry as Record<
      string,
      unknown
    >;
    const unknown = Object.keys(rest);
    if (unknown.length > 0)
      throw new EnforcementUsageError(`${at} has fields no profile has: ${unknown.join(", ")}.`);
    if (typeof ruleId !== "string" || ruleId.length === 0)
      throw new EnforcementUsageError(`${at} names no ruleId.`);
    if (none !== undefined && typeof none !== "string")
      throw new EnforcementUsageError(`${at}: none is a reason.`);
    if (dropDenials !== undefined && typeof dropDenials !== "boolean")
      throw new EnforcementUsageError(`${at}: dropDenials is true or false.`);
    const point = strings(points, "points", at);
    const gaps = strings(noMechanism, "noMechanism", at);
    return enforcementProfile(ruleId, {
      ...(point === undefined ? {} : { point }),
      ...(gaps === undefined ? {} : { noMechanism: gaps }),
      ...(none === undefined ? {} : { none }),
      ...(dropDenials === true ? { dropDenials } : {}),
    });
  });
}

export async function readEnforcementProfiles(
  path: string,
): Promise<KnowledgeRuleEnforcementProfileInput[]> {
  const stats = await stat(path).catch(() => null);
  if (stats === null || !stats.isFile())
    throw new EnforcementUsageError(`The --from file ${path} is not a file.`);
  if (stats.size > MAXIMUM_PROFILE_FILE_BYTES)
    throw new EnforcementUsageError(
      `The --from file ${path} is over ${MAXIMUM_PROFILE_FILE_BYTES} bytes.`,
    );
  return parseEnforcementProfiles(await readFile(path, "utf8"));
}
