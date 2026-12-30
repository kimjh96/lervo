// ADR-0809: an owner rule that takes content from canonical document sections is judged again when
// one of them changes. The repository document is canonical, so the rule keeps only each section's
// path, heading, and the hash of the text it last agreed with. A changed hash sends the rule, the
// owner's words, and the sections as they are now to the same independent check intake runs. A
// rule the check no longer agrees with is queued to be stated again from the same words and the
// sections as they are now (instruction-capture-restatement.ts); it stays in force meanwhile.
import {
  durableInstructionCrossCheckRequest,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  readCitedSection,
  storedRuleText,
  type CitedSectionText,
  type DurableInstructionCrossCheckRequest,
  type DurableInstructionCrossCheckVerdict,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";

import {
  queueCitedRestatement,
  RESTATEMENT_REASON_PREFIX,
} from "./instruction-capture-restatement.js";
import { ruleSourceCheck } from "./instruction-capture-rule-check.js";
import {
  citingRuleSources,
  writeRuleSourceCitations,
  type RuleSource,
  type RuleSourceCitedSection,
  type UnreadRuleSource,
} from "./instruction-capture-rule-source.js";
import { StoredContentUnreadNow } from "./stored-object-failure.js";

/** What the independent check answered about one rule; `deferred` stops the pass. */
export type CitedRuleJudgment =
  | ({ status: "judged" } & DurableInstructionCrossCheckVerdict)
  | { status: "failed" }
  | { status: "deferred"; reason: string };

/**
 * `reanchored`: the rule still agrees, so the new section text is what it is judged on now.
 * `diverged`: it no longer agrees, or a section is gone; the rule stays in force and is shown as
 * Lervo debt until a later judgment agrees or the rule is restated or retired. A rule that no longer
 * agrees with sections that are all there is queued to be restated. `failed`: the check
 * gave no valid answer, so the sections are unchanged and the rule is asked again only after
 * `FAILED_CITED_JUDGMENT_RETRY_MILLISECONDS`.
 */
export type CitedRuleOutcome = "reanchored" | "diverged" | "failed";

/** A cited section's reason when it is no longer in the repository. */
export const CITED_SECTION_MISSING = "cited_section_missing";

/**
 * Whether the knowledge resident restates a diverged rule itself. It does not when a section the rule
 * cites is gone, so there is nothing to restate from, nor when its restatement could not be queued or
 * was held without being stored (`restatement_` reasons): an agent restates or retires the rule.
 */
export function residentRestatesDivergedRule(
  sections: readonly { reasonIds: readonly string[] }[],
): boolean {
  return !sections.some((section) =>
    section.reasonIds.some(
      (id) => id === CITED_SECTION_MISSING || id.startsWith(RESTATEMENT_REASON_PREFIX),
    ),
  );
}

/** The rule's record is there and did not open now, so whether it is in force is not known. */
const UNREAD_NOW = Symbol("unread_now");

async function ruleNow(
  read: (path: string) => Promise<string | null>,
  path: string,
): Promise<string | null | typeof UNREAD_NOW> {
  try {
    return await read(path);
  } catch (error) {
    if (error instanceof StoredContentUnreadNow) return UNREAD_NOW;
    throw error;
  }
}

/** At most this many rules are judged in one cycle; each is one provider call. */
export const MAXIMUM_CITED_RULE_JUDGMENTS_PER_CYCLE = 2;

/**
 * A rule whose judgment failed waits this long, as a held rule's failed review does, so a rule the
 * check cannot answer never takes every cycle's calls and hourly budget from the rules after it.
 */
export const FAILED_CITED_JUDGMENT_RETRY_MILLISECONDS = 3_600_000;

/** Whether the rule's last judgment failed too recently to ask again. */
function waitingAfterFailure(source: RuleSource, now: Date): boolean {
  if (source.citedJudgmentFailedAt === undefined) return false;
  const since = now.getTime() - Date.parse(source.citedJudgmentFailedAt);
  return Number.isFinite(since) && since < FAILED_CITED_JUDGMENT_RETRY_MILLISECONDS;
}

function ruleInstruction(content: string): GroundedDurableInstruction | null {
  const text = storedRuleText(content);
  if (text === null) return null;
  return {
    disposition: "canonical",
    speechAct: "directive",
    authority: "explicit_user",
    durability: "repository",
    operation: "add",
    scope: { kind: "repository", paths: [] },
    title: text.title,
    statement: text.statement,
    exceptions: [...text.exceptions],
    risk: "low",
    conflict: "none",
    confidence: "high",
    reasonIds: [],
  };
}

/** Each cited section as the repository holds it now; null where it is gone. */
async function currentSections(
  root: string,
  source: RuleSource,
): Promise<Array<{ cited: RuleSourceCitedSection; now: CitedSectionText | null }>> {
  return Promise.all(
    (source.citedSections ?? []).map(async (cited) => {
      const read = await readCitedSection(root, { path: cited.path, heading: cited.heading });
      return { cited, now: "refusal" in read ? null : read };
    }),
  );
}

const nowHash = (entry: { now: CitedSectionText | null }) => entry.now?.contentHash ?? null;

/** Whether the rule must be judged on the sections as they are now. */
function judgmentDue(sections: Awaited<ReturnType<typeof currentSections>>): boolean {
  return sections.some(
    (entry) =>
      nowHash(entry) !== entry.cited.contentHash &&
      // A divergence already judged on these exact bytes is not asked again.
      (entry.cited.diverged === undefined || entry.cited.diverged.contentHash !== nowHash(entry)),
  );
}

/**
 * Whether any rule's cited sections changed since it last agreed with them, and it is not waiting
 * after a failed judgment, or a section shows a divergence it no longer has: the cheap check.
 */
export async function citedRuleJudgmentDue(root: string, now: Date): Promise<boolean> {
  for (const source of (await citingRuleSources(root)).sources) {
    const sections = await currentSections(root, source);
    if (returned(sections)) return true;
    if (judgmentDue(sections) && !waitingAfterFailure(source, now)) return true;
  }
  return false;
}

/** A section still shows a divergence while it holds the text the rule agreed with again. */
function returned(sections: Awaited<ReturnType<typeof currentSections>>): boolean {
  return sections.some(
    (entry) => entry.cited.diverged !== undefined && nowHash(entry) === entry.cited.contentHash,
  );
}

/** The citations with the divergence cleared from each section back at the agreed text. */
function withoutReturned(
  sections: Awaited<ReturnType<typeof currentSections>>,
): RuleSourceCitedSection[] {
  return sections.map((entry) => {
    if (entry.cited.diverged === undefined || nowHash(entry) !== entry.cited.contentHash)
      return entry.cited;
    const { diverged: _diverged, ...kept } = entry.cited;
    return kept;
  });
}

/** The citations after a judgment: re-anchored on agreement, marked diverged otherwise. */
function settled(
  sections: Awaited<ReturnType<typeof currentSections>>,
  outcome: { agreed: true } | { agreed: false; reasonIds: string[]; at: string },
): RuleSourceCitedSection[] {
  return sections.map(({ cited, now }) => {
    const { diverged: _diverged, ...kept } = cited;
    if (outcome.agreed) return { ...kept, contentHash: now!.contentHash };
    if (now?.contentHash === cited.contentHash) return kept;
    return {
      ...kept,
      diverged: {
        contentHash: now?.contentHash ?? null,
        at: outcome.at,
        reasonIds: now === null ? [CITED_SECTION_MISSING] : outcome.reasonIds,
      },
    };
  });
}

/**
 * Judges again each rule whose cited sections changed since it last agreed with them, up to the
 * cycle's limit, in rule ID order. A section that returned to the text the rule agreed with clears
 * its divergence without a call. A rule no longer in force is not judged, one whose record does not
 * open is passed over until the next cycle, and a rule whose last
 * judgment failed waits `FAILED_CITED_JUDGMENT_RETRY_MILLISECONDS` while the rules after it are.
 */
export async function rejudgeCitedRules(input: {
  repositoryRoot: string;
  /** An active rule's stored text by its generated path; null when it is not in force. */
  readRule: (path: string) => Promise<string | null>;
  ask: (request: DurableInstructionCrossCheckRequest) => Promise<CitedRuleJudgment>;
  /** Whether the budget still has room for one more call; a full budget ends the pass. */
  canAsk?: () => boolean;
  now: Date;
  limit?: number;
}): Promise<{
  judged: Array<{ ruleId: string; outcome: CitedRuleOutcome }>;
  deferred: string | null;
}> {
  const root = input.repositoryRoot;
  const limit = input.limit ?? MAXIMUM_CITED_RULE_JUDGMENTS_PER_CYCLE;
  const judged: Array<{ ruleId: string; outcome: CitedRuleOutcome }> = [];
  for (const source of (await citingRuleSources(root)).sources) {
    if (judged.length >= limit) break;
    const sections = await currentSections(root, source);
    const due = judgmentDue(sections);
    const marked = sections.some((entry) => entry.cited.diverged !== undefined);
    if (!due && !marked) continue;
    if (returned(sections)) {
      // A section back at the text the rule agreed with diverges no more, whatever the others do.
      await writeRuleSourceCitations(root, source, withoutReturned(sections), {
        failedAt: source.citedJudgmentFailedAt,
      });
      if (!due) continue;
    }
    const content = await ruleNow(
      input.readRule,
      `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${source.ruleId}.md`,
    );
    // Its marks stay and it stays due, for the next cycle; attention names the store as unreadable.
    if (content === UNREAD_NOW) continue;
    const instruction = content === null ? null : ruleInstruction(content);
    if (instruction === null) {
      // A rule out of force asks nothing of agents, so a divergence of it is no debt either.
      if (marked)
        await writeRuleSourceCitations(
          root,
          source,
          sections.map(({ cited: { diverged: _diverged, ...kept } }) => kept),
        );
      continue;
    }
    if (!due) continue;
    const at = input.now.toISOString();
    if (sections.some((entry) => entry.now === null)) {
      await writeRuleSourceCitations(
        root,
        source,
        settled(sections, { agreed: false, reasonIds: [CITED_SECTION_MISSING], at }),
      );
      judged.push({ ruleId: source.ruleId, outcome: "diverged" });
      continue;
    }
    if (waitingAfterFailure(source, input.now)) continue;
    if (input.canAsk !== undefined && !input.canAsk()) break;
    const answer = await input.ask(
      durableInstructionCrossCheckRequest({
        ownerText: source.ownerWords.join("\n\n"),
        precedingAgentTurn: null,
        ownerQuotes: source.ownerWords,
        instruction,
        citedSections: sections.map((entry) => entry.now!),
      }),
    );
    if (answer.status === "deferred") return { judged, deferred: answer.reason };
    if (answer.status === "failed") {
      await writeRuleSourceCitations(root, source, withoutReturned(sections), { failedAt: at });
      judged.push({ ruleId: source.ruleId, outcome: "failed" });
      continue;
    }
    const agreed = answer.verdict === "agree";
    const reasonIds = answer.reasonIds.length > 0 ? answer.reasonIds : [answer.verdict];
    // One divergence is queued once: the sections' hashes are part of the record's identity.
    const restatement = agreed
      ? null
      : await queueCitedRestatement(root, {
          source,
          sections: sections.map((entry) => entry.now!),
          rule: { title: instruction.title!, statement: instruction.statement! },
          now: input.now,
        });
    await writeRuleSourceCitations(
      root,
      source,
      settled(
        sections,
        agreed
          ? { agreed: true }
          : {
              agreed: false,
              // A restatement that cannot be queued says why beside the check's reasons.
              reasonIds:
                restatement?.status === "skipped"
                  ? [...reasonIds, `${RESTATEMENT_REASON_PREFIX}${restatement.reason}`]
                  : reasonIds,
              at,
            },
      ),
      { check: ruleSourceCheck("sections_changed", answer, input.now) },
    );
    judged.push({ ruleId: source.ruleId, outcome: agreed ? "reanchored" : "diverged" });
  }
  return { judged, deferred: null };
}

/** A rule whose cited sections no longer say what it says. */
export interface DivergedCitedRule {
  ruleId: string;
  sections: Array<{ path: string; heading: string; at: string; reasonIds: string[] }>;
}

/**
 * The rules this Mac shows as diverged from a section they cite, for attention, and the rule
 * sources that did not read, whose rules may have diverged too.
 */
export async function divergedCitedRules(
  root: string,
): Promise<{ rules: DivergedCitedRule[]; unread: UnreadRuleSource[] }> {
  const { sources, unread } = await citingRuleSources(root);
  const rules = sources.flatMap((source) => {
    const sections = (source.citedSections ?? []).flatMap((cited) =>
      cited.diverged === undefined
        ? []
        : [
            {
              path: cited.path,
              heading: cited.heading,
              at: cited.diverged.at,
              reasonIds: cited.diverged.reasonIds,
            },
          ],
    );
    return sections.length === 0 ? [] : [{ ruleId: source.ruleId, sections }];
  });
  return { rules, unread };
}
