import {
  knowledgeRuleUnscoped,
  type KnowledgeRuleAction,
  type KnowledgeRulePhase,
  type KnowledgeRuleProfile,
} from "./knowledge-rule-profile.js";

/** A consequential action whose rules are delivered just before it (delivery, "Before an action"). */
export type KnowledgeConsequentialAction = Exclude<KnowledgeRuleAction, "edit">;

/**
 * What a delivery answers (delivery, "What is delivered"). Paths are repository-relative with
 * forward slashes; a directory ends with `/`.
 *
 * - `session_start`: the session's first context.
 * - `prompt`: a prompt of a session whose pre-tool hook was never observed, so no tool call will
 *   bring its rules.
 * - `read`: a tool call that reads or searches these paths.
 * - `write`: a tool call that writes these paths.
 * - `written`: files an earlier command already wrote, as the checkout shows them (ADR-0886).
 * - `action`: a commit, push, merge, or claim about to run.
 */
export type KnowledgeDeliveryTrigger =
  | { kind: "session_start" }
  | { kind: "prompt" }
  | { kind: "read"; paths: readonly string[] }
  /**
   * `possible`: the call may write and names these paths, since it runs a program whose writes
   * Lervo does not model (ADR-0860). It selects only the rules for editing; none of its paths was
   * written.
   */
  | { kind: "write"; paths: readonly string[]; possible?: true }
  /**
   * `unseen`: the look at the checkout failed, so other files may have been written as well.
   * `earlierTurn`: an earlier turn wrote them all, and the context was emptied since (ADR-1054).
   * `held`: the call runs a program Lervo does not read, which may commit them, so it is denied
   * until the session holds their rules.
   */
  | {
      kind: "written";
      paths: readonly string[];
      unseen?: true;
      earlierTurn?: true;
      held?: true;
    }
  | { kind: "action"; action: KnowledgeConsequentialAction };

/** Who is acting, when known. Unknown never excludes a rule: a missed rule costs more. */
export interface KnowledgeDeliveryActor {
  role: string | null;
  phase: KnowledgeRulePhase | null;
}

const PLACEHOLDER = "\u0000inside";

function globExpression(glob: string): RegExp {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index]!;
    if (character === "*" && glob[index + 1] === "*") {
      // `**/` matches zero or more whole segments; a trailing `**` matches the rest.
      const slash = glob[index + 2] === "/";
      source += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (character === "*") source += "[^/]*";
    else if (character === "?") source += "[^/]";
    else source += character.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, "u");
}

/**
 * How narrowly `glob` matches `path`, or null when it does not: the count of its literal
 * characters, so `apps/cli/src/*.ts` outranks `apps/**`. A directory matches a glob that covers
 * everything inside it, never one narrower than it, so a search of the whole repository does not
 * bring every path rule at once.
 */
export function knowledgeGlobMatch(glob: string, path: string): number | null {
  // A literal path matches itself and everything below it, as applied instruction scope does.
  const literal = glob.replace(/\/$/u, "");
  const wildcard = literal.search(/[*?]/u);
  if (wildcard === -1)
    return path === literal || path.startsWith(`${literal}/`) ? literal.length : null;
  // Every tool call asks this for each path of each memory kept, and most name another folder. The
  // text before the first wildcard settles those, so only a glob that can match is compiled.
  if (!path.startsWith(literal.slice(0, wildcard))) return null;
  const expression = globExpression(glob.replace(/\/$/u, "/**"));
  const target = path.endsWith("/") ? `${path}${PLACEHOLDER}` : path;
  const matched = expression.test(target) || (path.endsWith("/") && expression.test(path));
  return matched ? glob.replace(/[*?]/gu, "").length : null;
}

function actorMatches(rule: KnowledgeRuleProfile, actor: KnowledgeDeliveryActor): boolean {
  const { roles, phases } = rule.scope;
  return (
    (roles.length === 0 || actor.role === null || roles.includes(actor.role)) &&
    (phases.length === 0 || actor.phase === null || phases.includes(actor.phase))
  );
}

/**
 * Whether `rule`'s scope selects it for `trigger`, and how narrowly: a higher number is a closer
 * match, 0 is a rule with no narrower scope, and null does not apply.
 *
 * - A session start selects every rule with no narrower scope, whatever its weight (ADR-0719).
 * - A prompt without tool hooks selects every rule its role and phase allow: no tool call will.
 * - A read selects the rules for its paths that name no action: a rule that names actions governs
 *   those acts, and the write or action it governs brings it, denied until it is delivered.
 * - A write selects the rules for its paths, and rules for editing without paths. A possible write
 *   selects only the rules for editing, with or without paths: it may write nothing, and a path
 *   rule that names no action comes with the read of its paths (ADR-0860).
 * - Files an earlier command wrote select what a write of them would have (ADR-0886).
 * - An action selects the rules that name it, with or without paths, since the hook does not
 *   read what a commit stages.
 * - A rule with no narrower scope applies to every action.
 */
export function knowledgeScopeMatch(
  rule: KnowledgeRuleProfile,
  trigger: KnowledgeDeliveryTrigger,
  actor: KnowledgeDeliveryActor,
): number | null {
  if (trigger.kind === "session_start") return knowledgeRuleUnscoped(rule.scope) ? 0 : null;
  if (!actorMatches(rule, actor)) return null;
  const { paths, actions } = rule.scope;
  if (trigger.kind === "prompt") return paths.length + actions.length > 0 ? 1 : 0;
  if (trigger.kind === "action") {
    if (actions.includes(trigger.action)) return 1 + paths.length;
    return actions.length === 0 && paths.length === 0 ? 0 : null;
  }
  if (actions.length > 0 && (trigger.kind === "read" || !actions.includes("edit"))) return null;
  if (trigger.kind === "write" && trigger.possible === true && !actions.includes("edit"))
    return null;
  if (paths.length === 0) return actions.length > 0 ? 1 : 0;
  let best: number | null = null;
  for (const glob of paths)
    for (const path of trigger.paths) {
      const match = knowledgeGlobMatch(glob, path);
      if (match !== null && (best === null || match + 1 > best)) best = match + 1;
    }
  return best;
}
