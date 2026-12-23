// Which conversations the text of a damaged launch-record file still names although their record no
// longer reads (ADR-0869). It says of each only what is surely its own; whether more was lost is
// another answer.
import { isHostedLaunchRecord, leadsItsWorkspace } from "./hosted-launch-record.js";
import { leadingFields } from "./hosted-launch-salvage.js";

/** A conversation that may be lost: its record did not read. */
export interface LostConversation {
  readonly workspaceId: string;
  /** Its branch, when what is left of its record surely names it. */
  readonly branch: string | null;
}

const WORKSPACE = /"workspaceId":\s*"(wsp_[0-9a-f]{24})"/g;

/**
 * The conversations named in `text` that are not in `restored`. Damage can put another record's
 * fields after a workspace, so a record speaks for itself only when its fields before the damage
 * make a whole one. Any other counts as a conversation without a branch, although it may have been
 * a member's or a removed one's, since nothing else would tell of it.
 */
export function lostConversationsIn(
  text: string,
  restored: ReadonlySet<string>,
): LostConversation[] {
  const lost = new Map<string, LostConversation>();
  for (const match of text.matchAll(WORKSPACE)) {
    const workspaceId = match[1]!;
    if (restored.has(workspaceId)) continue;
    const own = leadingFields(text, text.lastIndexOf("{", match.index));
    const record = isHostedLaunchRecord(own) && own.workspaceId === workspaceId ? own : null;
    if (record !== null && (!leadsItsWorkspace(record) || record.retiredAt !== undefined)) continue;
    const branch = record?.branch ?? lost.get(workspaceId)?.branch ?? null;
    lost.set(workspaceId, { workspaceId, branch });
  }
  return [...lost.values()];
}
