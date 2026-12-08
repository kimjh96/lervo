export interface RepositoryInstructionRouteInput {
  instructions: Array<{ path: string; instructionPaths: string[] }>;
  skills: Array<{ path: string }>;
  /**
   * The policy hands the repository's knowledge to the Lervo store: the rule folder is gone, so
   * the block names the store's own reader instead (pli_261323f5).
   */
  rulesInStore?: boolean;
}

/** The last line, which says where the owner rules are; ADR-0687 rollout states both forms. */
function ownerRuleLine(rulesInStore: boolean): string {
  const intake =
    "- Never record owner rules, corrections, or decisions in provider-private memory. Lervo captures them from the conversation and applies owner-stated rules automatically; to record one explicitly, use `lervo knowledge instruction intake`";
  return rulesInStore
    ? `${intake}, which writes to the Lervo store. Follow every owner rule Lervo delivers; read the current set with \`lervo knowledge rules\`.`
    : `${intake}. Follow every applied rule under \`docs/instructions/generated/\`.`;
}

export function repositoryInstructionRouteBlock(input: RepositoryInstructionRouteInput): string {
  return [
    "<!-- lervo:begin block=repository_instruction_routes schema=2 -->",
    "## Repository instruction bootstrap",
    "",
    "- Read the verified current state with `lervo workstream current --context` before continuing repository work.",
    '- Before changing repository bytes, resolve applicable canonical instructions and portable skills with `lervo knowledge query "<task purpose and target paths>"`; read the returned sources before acting. The knowledge registry is authoritative, so do not grow this entrypoint with one route per rule or skill.',
    "- Before completing a terminal turn, create the first bounded checkpoint with `lervo workstream start` or advance the existing snapshot with `lervo workstream update`; perform this agent bookkeeping without asking the user to run it.",
    "- Translate explicit natural-language requests to hire, assign, inspect, resolve, hand off, or retire repository agents into `lervo agent`, `lervo assignment`, and workstream operations yourself; when authority or scope is ambiguous, record one bounded pending decision instead of guessing or asking for a bookkeeping command.",
    "- Resolve roles with `lervo role list|show|validate`; treat the six built-ins as templates, author a lazy `.lervo/roles/<role-id>.json` source when a requested repository role does not exist, and never bypass version, hash, capability, verification, or ancestry validation.",
    "- Register every subagent with its parent and apply the same durable identity, scoped lease, path-conflict, evidence, verification, and finalization contracts used for root agents.",
    ownerRuleLine(input.rulesInStore === true),
    "<!-- lervo:end block=repository_instruction_routes -->",
    "",
  ].join("\n");
}

const beginMarker = /^(<!-- lervo:begin [^\n]*-->\n)\n*/u;
const endMarker = /\n+(<!-- lervo:end [^\n]*-->\n?)$/u;

/**
 * The route block spaced like the committed block it replaces (pli_4f7ad103). Prettier puts a blank
 * line between each marker comment and the Markdown next to it, so in a repository that formats
 * AGENTS.md the committed block never equaled the generated one: every knowledge plan asked to
 * remove the two blank lines, and the pre-push check refused the result. The spacing next to the
 * markers carries no meaning, so the block keeps the repository's.
 */
export function routeBlockSpacedLike(block: string, committed: string): string {
  const after = /^<!-- lervo:begin [^\n]*-->\n\n/u.test(committed) ? "\n" : "";
  const before = /\n\n<!-- lervo:end [^\n]*-->\n?$/u.test(committed) ? "\n\n" : "\n";
  return block.replace(beginMarker, `$1${after}`).replace(endMarker, `${before}$1`);
}
