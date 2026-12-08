// ADR-0761, the after-the-fact audit of denied effects: what a turn's tool calls did that a
// `tool_call` denial in force should have refused, read from local evidence only. A review or
// comment posted to a forge shows as the URL its call printed; a written path shows as the path
// the call wrote. The forge itself is never read (ADR-0700). Nothing here reads files, the store,
// or the clock.
import {
  knowledgeRuleCallBreach,
  knowledgeRuleCallDenial,
  type KnowledgeRuleCallDenialRule,
} from "./knowledge-rule-call-denials.js";

/** One tool call of a turn with its recorded result, as the audit reads it. */
export interface KnowledgeRuleEffectCall {
  readonly input: unknown;
  readonly output: string;
  /** False for a call the provider recorded as refused before it ran. */
  readonly ran: boolean;
  readonly calledAt: string | null;
  readonly answeredAt: string | null;
  /** The absolute paths the provider's reading says the call writes. */
  readonly writtenPaths: readonly string[];
}

/** A denied effect a turn's call had anyway: the rule, its check, and what the call did. */
export interface KnowledgeRuleEffectMiss {
  readonly ruleId: string;
  readonly title: string | null;
  readonly check: string;
  /** What the call did, such as `posted https://github.com/o/r/pull/1#issuecomment-2`. */
  readonly effect: string;
  /** When the call was answered, else when it was made, else null. */
  readonly at: string | null;
}

/** A review, review comment, or issue comment as a forge links to it once posted. */
const POSTED_URL =
  /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:pull|issues)\/\d+#(?:(issuecomment|pullrequestreview)-|(discussion_r))\d+$/u;
/** How far a posted object's own time may sit outside its call's time and still be its own. */
const CLOCK_MARGIN_MS = 2 * 60 * 1000;

function within(at: unknown, call: KnowledgeRuleEffectCall): boolean {
  if (typeof at !== "string" || call.calledAt === null || call.answeredAt === null) return false;
  const time = Date.parse(at);
  return (
    time >= Date.parse(call.calledAt) - CLOCK_MARGIN_MS &&
    time <= Date.parse(call.answeredAt) + CLOCK_MARGIN_MS
  );
}

/**
 * The URL of what the call posted, or null. A line that is the URL alone counts unless the call's
 * input names that URL or its kind, as a search or a read of it does. A JSON object that is the
 * whole output counts when its `html_url` is such a URL and it was created while the call ran, so
 * a read of an older comment does not; a JSON list is a listing and never counts.
 */
export function postedForgeUrl(call: KnowledgeRuleEffectCall): string | null {
  const asked = JSON.stringify(call.input ?? null);
  for (const line of call.output.split("\n")) {
    const url = line.trim();
    const posted = POSTED_URL.exec(url);
    const kind = posted?.[1] ?? posted?.[2];
    if (kind !== undefined && !asked.includes(url) && !asked.includes(kind)) return url;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.output);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const object = parsed as Record<string, unknown>;
  const url = object.html_url;
  if (typeof url !== "string" || !POSTED_URL.test(url)) return null;
  return within(object.created_at ?? object.submitted_at, call) ? url : null;
}

/**
 * Every denied effect the calls had, in call order, for the rules given: the rules whose denial
 * was in force when the turn ran. A call that never ran had no effect.
 */
export function knowledgeRuleEffectMisses(
  rules: readonly KnowledgeRuleCallDenialRule[],
  calls: readonly KnowledgeRuleEffectCall[],
  where: { home: string; realPath?: (path: string) => string },
): KnowledgeRuleEffectMiss[] {
  const misses: KnowledgeRuleEffectMiss[] = [];
  for (const call of calls) {
    if (!call.ran) continue;
    const at = call.answeredAt ?? call.calledAt;
    for (const rule of rules)
      for (const point of rule.enforcement?.points ?? []) {
        if (point.point !== "tool_call") continue;
        const denial = knowledgeRuleCallDenial(point.check);
        if (denial === null || denial === "invalid") continue;
        let effect: string | null = null;
        if (denial.name === "github_review") {
          const url = postedForgeUrl(call);
          effect = url === null ? null : `posted ${url}`;
        } else if (denial.name === "path" && call.writtenPaths.length > 0) {
          const breach = knowledgeRuleCallBreach(denial, {
            actions: [],
            githubUnread: null,
            namedPaths: call.writtenPaths,
            home: where.home,
            ...(where.realPath === undefined ? {} : { realPath: where.realPath }),
          });
          effect = breach === null ? null : breach.replace(/^it reaches /u, "wrote ");
        }
        if (effect !== null)
          misses.push({ ruleId: rule.ruleId, title: rule.title, check: point.check, effect, at });
      }
  }
  return misses;
}
