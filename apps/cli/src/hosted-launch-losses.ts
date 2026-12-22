// Which conversations the text of a damaged launch-record file still names although their record no
// longer reads (ADR-0869). It names only what is legible; whether more was lost is another answer.

/** A conversation whose record did not read. */
export interface LostConversation {
  readonly workspaceId: string;
  /** Its branch, when that is still legible. */
  readonly branch: string | null;
}

const WORKSPACE = /"workspaceId":\s*"(wsp_[0-9a-f]{24})"/g;
const BRANCH = /"branch":\s*"([^"\\\n]+)"/;
/** A field that says the record was a member's, a reader's, or a removed conversation's. */
const NOT_AN_OPEN_LEAD = /"(?:room|access|retiredAt)":/;

/**
 * The conversations named in `text` that are not in `restored`. Each record writes its workspace
 * first, so what follows it, up to the next one, is its own. A record cut before the field that
 * makes it a member's counts as a conversation, since nothing else would tell of it.
 */
export function lostConversationsIn(
  text: string,
  restored: ReadonlySet<string>,
): LostConversation[] {
  const lost = new Map<string, LostConversation>();
  const named = [...text.matchAll(WORKSPACE)];
  for (const [index, match] of named.entries()) {
    const workspaceId = match[1]!;
    if (restored.has(workspaceId)) continue;
    const own = text.slice(match.index, named[index + 1]?.index);
    if (NOT_AN_OPEN_LEAD.test(own)) continue;
    const branch = BRANCH.exec(own)?.[1] ?? lost.get(workspaceId)?.branch ?? null;
    lost.set(workspaceId, { workspaceId, branch });
  }
  return [...lost.values()];
}
