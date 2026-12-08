// ADR-0761, the after-the-fact audit of denied effects: what a turn's tool calls did that a
// `tool_call` denial in force should have refused, read from local evidence only. Each kind of
// evidence answers a different miss. A call that ran though the call-time check, read again from
// its input, refuses it ran without the hook's refusal. A review or comment URL the call printed,
// and an entry under a denied directory the file system shows changed while the call ran, are
// effects the call's text could not show. The forge itself is never read (ADR-0700). Nothing here
// reads files, the store, or the clock.
import {
  knowledgeRuleCallBreach,
  knowledgeRuleCallDenial,
  type KnowledgeRuleCallDenial,
  type KnowledgeRuleCallDenialRule,
  type KnowledgeRuleCallFacts,
} from "./knowledge-rule-call-denials.js";

/** One tool call of a turn with its recorded result, as the audit reads it. */
export interface KnowledgeRuleEffectCall {
  readonly input: unknown;
  readonly output: string;
  /** False for a call the provider recorded as refused before it ran. */
  readonly ran: boolean;
  readonly calledAt: string | null;
  readonly answeredAt: string | null;
  /** What the call-time check reads of the call, read again from its input by the same reading. */
  readonly facts: Pick<KnowledgeRuleCallFacts, "actions" | "githubUnread" | "namedPaths">;
}

/** An entry under a denied directory, from the file system, and when it last changed. */
export interface KnowledgeRuleEffectChange {
  readonly path: string;
  readonly at: string;
}

/** Where the audit compares paths, and the changes the file system shows under each directory. */
export interface KnowledgeRuleEffectPlace {
  readonly home: string;
  readonly realPath?: (path: string) => string;
  /** Per `deny path` directory as the check writes it, the changes the file system shows. */
  readonly changes?: ReadonlyMap<string, readonly KnowledgeRuleEffectChange[]>;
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
  /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:pull|issues)\/\d+#(?:(issuecomment|pullrequestreview)-|(discussion_r))(\d+)$/u;
/** How far a posted object's own time may sit outside its call's time and still be its own. */
const CLOCK_MARGIN_MS = 2 * 60 * 1000;
/** How far a file system change may sit outside its call's recorded time: the same clock. */
const CHANGE_MARGIN_MS = 1000;

function within(at: unknown, call: KnowledgeRuleEffectCall, marginMs: number): boolean {
  if (typeof at !== "string" || call.calledAt === null || call.answeredAt === null) return false;
  const time = Date.parse(at);
  return (
    time >= Date.parse(call.calledAt) - marginMs && time <= Date.parse(call.answeredAt) + marginMs
  );
}

/**
 * The URL of what the call posted, or null. A posted URL on a line of its own counts when it is
 * the only one the output holds and the call's input names neither it, its kind, nor its number,
 * as a search or a read of it does; a listing prints several. A JSON object that is the whole
 * output counts when its `html_url` is such a URL and it was created while the call ran, so a read
 * of an older comment does not; a JSON list is a listing and never counts.
 */
export function postedForgeUrl(call: KnowledgeRuleEffectCall): string | null {
  const asked = JSON.stringify(call.input ?? null);
  const lines = new Set(
    call.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => POSTED_URL.test(line)),
  );
  if (lines.size === 1) {
    const [url] = lines as unknown as [string];
    const [, kind, inline, number] = POSTED_URL.exec(url)!;
    const named =
      asked.includes(url) ||
      asked.includes((kind ?? inline)!) ||
      new RegExp(`(?<!\\d)${number}(?!\\d)`, "u").test(asked);
    return named ? null : url;
  }
  if (lines.size > 1) return null;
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
  return within(object.created_at ?? object.submitted_at, call, CLOCK_MARGIN_MS) ? url : null;
}

/** The changes under a denied directory that fall while the call ran, as one effect, or null. */
function changedWhileRan(
  call: KnowledgeRuleEffectCall,
  changes: readonly KnowledgeRuleEffectChange[],
  under: string,
): string | null {
  const ran = changes.filter((change) => within(change.at, call, CHANGE_MARGIN_MS));
  if (ran.length === 0) return null;
  const first = ran[0]!.path;
  return ran.length === 1
    ? `changed ${first} while the call ran, under ${under}`
    : `changed ${ran.length} entries while the call ran, under ${under}, first ${first}`;
}

/** What the call-time check refuses in a call that ran, as an effect, or null. */
function ranUnrefused(
  denial: KnowledgeRuleCallDenial,
  call: KnowledgeRuleEffectCall,
  where: KnowledgeRuleEffectPlace,
): string | null {
  const breach = knowledgeRuleCallBreach(denial, {
    ...call.facts,
    home: where.home,
    ...(where.realPath === undefined ? {} : { realPath: where.realPath }),
  });
  // The refusal's advice is for the model; the record keeps what the call did.
  return breach === null ? null : `ran unrefused: ${breach.split("; ")[0]}`;
}

/**
 * Every denied effect the calls had, in call order, for the rules given: the rules whose denial
 * was in force when the turn ran. A call that never ran had no effect.
 */
export function knowledgeRuleEffectMisses(
  rules: readonly KnowledgeRuleCallDenialRule[],
  calls: readonly KnowledgeRuleEffectCall[],
  where: KnowledgeRuleEffectPlace,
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
        const url = denial.name === "github_review" ? postedForgeUrl(call) : null;
        const effects = [
          ranUnrefused(denial, call, where),
          url === null ? null : `posted ${url}`,
          denial.name === "path"
            ? changedWhileRan(call, where.changes?.get(denial.under) ?? [], denial.under)
            : null,
        ];
        for (const effect of effects)
          if (effect !== null)
            misses.push({ ruleId: rule.ruleId, title: rule.title, check: point.check, effect, at });
      }
  }
  return misses;
}
