/*
 * The record of how an owner rule's scope was derived, as a `rule_profile` item keeps it (rule
 * lifecycle, "Deriving scope"): its shape, the versions a decision is made on, and its reader.
 */

/** Who gave one answer of a scope derivation; what the provider did not tell is null or empty. */
export interface KnowledgeRuleScopeAnswerSource {
  provider: string | null;
  /** The model IDs the call's run named; empty when it named none. */
  models: string[];
  /** The provider CLI's own version text. */
  cliVersion: string | null;
}

const STAGES = ["derive", "check"] as const;

export interface KnowledgeRuleScopeAnsweredBy extends KnowledgeRuleScopeAnswerSource {
  stage: (typeof STAGES)[number];
}

/**
 * The version of each input a scope decision is made on now. A decision records the versions it was
 * made on, and one made on an older version is due again; see `knowledgeRuleScopeDue`.
 */
export const KNOWLEDGE_RULE_SCOPE_SCHEMES = {
  reachScheme: 2,
  mapScheme: 2,
  actionScheme: 2,
  probeScheme: 2,
} as const;

/** The reaches a decision chooses between (ADR-0729). */
export const KNOWLEDGE_RULE_SCOPE_REACHES = ["every_reply", "narrower"] as const;
export type KnowledgeRuleScopeReach = (typeof KNOWLEDGE_RULE_SCOPE_REACHES)[number];

const OUTCOMES = ["derived", "unsure", "withdrawn"] as const;
const DECIDERS = ["owner", "lervo"] as const;

/**
 * The record of one scope derivation, kept in the profile version it wrote, so the version is its
 * evidence. `derived`: the scope and documents the profile holds were derived and cross-checked.
 * `unsure`: the rule keeps the scope its text names, repository-wide when it names none, and
 * `reasonIds` say why; see `knowledgeRuleScopeDue` for when it is derived again. `withdrawn`: a
 * restore took a derived scope back, and the same text is not derived again.
 */
export interface KnowledgeRuleScopeDerivation {
  /** The content hash of the rule text it was derived on. */
  basedOn: string;
  outcome: (typeof OUTCOMES)[number];
  reasonIds: string[];
  /**
   * The reaches the decision chose between: `2` for `every_reply` and `narrower` (ADR-0729).
   * Absent in a decision made under the old `repository` reach.
   */
  reachScheme?: typeof KNOWLEDGE_RULE_SCOPE_SCHEMES.reachScheme;
  /**
   * The map the decision read: `2` when each area listed its files (ADR-0739). Absent in a
   * decision made on a map of area names only.
   */
  mapScheme?: typeof KNOWLEDGE_RULE_SCOPE_SCHEMES.mapScheme;
  /**
   * The meaning of actions the decision read: `2` when a read never brought an `edit` rule and a
   * rule about whether or when an act happens also governed `assign` (ADR-0856). Absent in a
   * decision made before.
   */
  actionScheme?: typeof KNOWLEDGE_RULE_SCOPE_SCHEMES.actionScheme;
  /**
   * What the check saw of the areas a scope of paths left out: `2` when it also saw where the texts
   * the proposal expects in governed work occur there (ADR-1010). Absent in a decision made on
   * names only.
   */
  probeScheme?: typeof KNOWLEDGE_RULE_SCOPE_SCHEMES.probeScheme;
  /**
   * On a derived scope of paths whose proposal named no text that could be searched: what the scope
   * leaves out is unknown, so the rule is derived again after the retry wait (ADR-1010).
   */
  leftOutUnsearched?: true;
  /** The reach a `derived` decision placed the rule in; absent otherwise. */
  reach?: KnowledgeRuleScopeReach;
  /**
   * Each scope entry and document, with the words of the rule that ground it. The conversation
   * language an `every_reply` rule fixes is the target `language:<tag>`; it is evidence for the
   * language check, never a language Lervo reads (ADR-0729).
   */
  grounds: { target: string; quote: string }[];
  /** sha256 digests of the derivation's and the cross-check's responses, or the restore's evidence. */
  evidenceRefs: string[];
  /**
   * Who gave each response in `evidenceRefs`, in the same order; empty when no response decided it.
   * Absent in a restore and in a decision made before this was recorded, so who answered is unknown.
   */
  answeredBy?: KnowledgeRuleScopeAnsweredBy[];
  /**
   * The digest of what the derivation read: the rule's text, both instructions, and the repository
   * map. An unsure judgment is derived again only once it changes.
   */
  inputsDigest?: string;
  by: (typeof DECIDERS)[number];
  decidedAt: string;
}

const CONTENT_HASH = /^sha256:[a-f0-9]{64}$/u;

const oneOf = (values: readonly string[], value: unknown) =>
  typeof value === "string" && values.includes(value);

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

const textOrNull = (value: unknown) => value === null || typeof value === "string";

export function validKnowledgeRuleScopeAnswerSource(
  value: unknown,
): value is KnowledgeRuleScopeAnswerSource {
  const source = value as Partial<KnowledgeRuleScopeAnswerSource> | null;
  return (
    typeof source === "object" &&
    source !== null &&
    textOrNull(source.provider) &&
    strings(source.models) &&
    textOrNull(source.cliVersion)
  );
}

const answeredByReads = (value: unknown): value is KnowledgeRuleScopeAnsweredBy[] =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      validKnowledgeRuleScopeAnswerSource(entry) &&
      oneOf(STAGES, (entry as KnowledgeRuleScopeAnsweredBy).stage),
  );

/** Whether a stored derivation record reads; a profile with one that does not is unreadable. */
export function validKnowledgeRuleScopeDerivation(
  value: unknown,
): value is KnowledgeRuleScopeDerivation {
  const derivation = value as Partial<KnowledgeRuleScopeDerivation> | null;
  return (
    typeof derivation === "object" &&
    derivation !== null &&
    typeof derivation.basedOn === "string" &&
    CONTENT_HASH.test(derivation.basedOn) &&
    oneOf(OUTCOMES, derivation.outcome) &&
    strings(derivation.reasonIds) &&
    strings(derivation.evidenceRefs) &&
    (derivation.answeredBy === undefined || answeredByReads(derivation.answeredBy)) &&
    oneOf(DECIDERS, derivation.by) &&
    typeof derivation.decidedAt === "string" &&
    (derivation.reachScheme === undefined ||
      derivation.reachScheme === KNOWLEDGE_RULE_SCOPE_SCHEMES.reachScheme) &&
    (derivation.mapScheme === undefined ||
      derivation.mapScheme === KNOWLEDGE_RULE_SCOPE_SCHEMES.mapScheme) &&
    (derivation.actionScheme === undefined ||
      derivation.actionScheme === KNOWLEDGE_RULE_SCOPE_SCHEMES.actionScheme) &&
    (derivation.probeScheme === undefined ||
      derivation.probeScheme === KNOWLEDGE_RULE_SCOPE_SCHEMES.probeScheme) &&
    (derivation.leftOutUnsearched === undefined || derivation.leftOutUnsearched === true) &&
    (derivation.reach === undefined || oneOf(KNOWLEDGE_RULE_SCOPE_REACHES, derivation.reach)) &&
    (derivation.inputsDigest === undefined ||
      (typeof derivation.inputsDigest === "string" &&
        CONTENT_HASH.test(derivation.inputsDigest))) &&
    Array.isArray(derivation.grounds) &&
    derivation.grounds.every(
      (ground) =>
        typeof ground === "object" &&
        ground !== null &&
        typeof ground.target === "string" &&
        typeof ground.quote === "string",
    )
  );
}
