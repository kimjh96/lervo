import type {
  KnowledgeConsequentialAction,
  KnowledgeDeliveryTrigger,
} from "./knowledge-delivery-scope.js";
import type { KnowledgeRuleProfile } from "./knowledge-rule-profile.js";

// The lines a knowledge delivery puts around the rules it carries: what it names, counts, and
// defers, worded for the agent that reads them (delivery, "What is delivered").

const showCommand = (ruleId: string) => `\`lervo knowledge rules show ${ruleId}\``;

export function titleLine(rule: KnowledgeRuleProfile): string {
  const state =
    rule.state === "dormant" ? `dormant, ${rule.dormantBecause ?? "scope_unmatched"}` : rule.weight;
  return `- ${rule.title} (${state}) · ${showCommand(rule.ruleId)}`;
}

/** Leads the IDs of rules an answer had no room for, when only their own command brings them. */
const OMITTED =
  "Also applies, not shown for space; read each with `lervo knowledge rules show <rule-id>`: ";
/** Leads them at a tool call, whose session gets each one whole by itself (ADR-1196). */
const OMITTED_UNTIL_LATER =
  "Also applies; each comes in full later in this answer or with a later tool call. Read one now with `lervo knowledge rules show <rule-id>`: ";

/**
 * The line for rules left out for space, and how many of them, from the first, it names by ID. A
 * tool call's come by themselves in the answers that follow (`comesLater`, ADR-1196).
 */
export function omittedLine(
  ruleIds: readonly string[],
  room: number,
  comesLater: boolean,
): { text: string; named: number } {
  if (ruleIds.length === 0) return { text: "", named: 0 };
  const head = comesLater ? OMITTED_UNTIL_LATER : OMITTED;
  let listed = ruleIds.length;
  for (; listed > 0; listed -= 1) {
    const rest = ruleIds.length - listed;
    const line = `${head}${ruleIds.slice(0, listed).join(", ")}${rest > 0 ? `, +${rest} more` : ""}.`;
    if (line.length <= room) return { text: line, named: listed };
  }
  return { text: `${head}+${ruleIds.length} more (\`lervo knowledge rules\`).`, named: 0 };
}

/** Says how many more rules the call selects, without naming them in place of their text. */
export function actionDeferredLine(count: number): string {
  const rules = count === 1 ? "rule this call selects comes" : "rules this call selects come";
  return `${count} more owner ${rules} in full when you repeat it; the call runs once you hold them all.`;
}

/** Files a line about earlier writes names; the rest are counted. */
const NAMED_WRITTEN_PATHS = 3;

/**
 * Says why rules for editing arrive after the files were written, and what to do (ADR-0886).
 * `unseen` says that other files may have been written, since the look for them failed (ADR-0908).
 * Files only an earlier turn wrote were checked in it, so their rules are for the next edit alone.
 */
export function writtenFilesLine(
  written: Omit<Extract<KnowledgeDeliveryTrigger, { kind: "written" }>, "kind">,
): string {
  const { paths, unseen, earlierTurn } = written;
  if (paths.length === 0)
    return "Lervo could not see which files your earlier commands wrote. If they edited any, check those files against these rules and correct what breaks one.";
  const rest = paths.length - NAMED_WRITTEN_PATHS;
  const named = paths.slice(0, NAMED_WRITTEN_PATHS).join(", ");
  const files = `${named}${rest > 0 ? `, +${rest} more` : ""}`;
  if (earlierTurn === true)
    return `These rules cover files an earlier turn of this session wrote (${files}). Follow them when you edit again.`;
  const cover = `These rules cover files an earlier command wrote (${files}).`;
  return unseen === true
    ? `${cover} Lervo could not see whether your earlier commands wrote others. Check those files, and any others they edited, against these rules and correct what breaks one.`
    : `${cover} Check those files against them and correct what breaks one.`;
}

/** Says why a start brings rules for actions before the next one, and when to follow them. */
export function takenActionsLine(actions: readonly KnowledgeConsequentialAction[]): string {
  const taken = actions.map((action) => action.replaceAll("_", " ")).join(", ");
  return `These rules cover acts this session has taken or tried (${taken}). Follow them at your next such act.`;
}

/** Says how many parts of a start's rules no part handler was left to print. */
export function partsToComeLine(count: number): string {
  const parts = count === 1 ? "part" : "parts";
  return `${count} more ${parts} of these rules come in full with your next tool calls, or before the act they cover.`;
}

/** Says how many more rules for written files are still to come, without holding the call. */
export function writtenDeferredLine(count: number): string {
  const rules = count === 1 ? "rule for editing files comes" : "rules for editing files come";
  return `${count} more owner ${rules} in full with your next tool call.`;
}

export function deferredLine(count: number): string {
  const rules =
    count === 1
      ? "rule that applies to every action comes"
      : "rules that apply to every action come";
  return `${count} more owner ${rules} in full with the next answer; read all now with \`lervo knowledge rules\`.`;
}

/** Names the rules for every action that no hook answer can carry whole (ADR-0719). */
export function repositoryRuleTooLongLine(ruleIds: readonly string[]): string {
  if (ruleIds.length === 0) return "";
  return `Owner rules that apply to every action but are too long for one hook answer; read each in full now with \`lervo knowledge rules show <rule-id>\`: ${ruleIds.join(", ")}.`;
}

export function sessionCountLine(remaining: number): string {
  return `${remaining} more owner rule${remaining === 1 ? "" : "s"} reach you before the reads and actions they cover. Read any now with \`lervo knowledge rules show <rule-id>\` (all: \`lervo knowledge rules\`).`;
}
