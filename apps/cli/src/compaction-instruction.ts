// ADR-1095: what a hosted agent's session tells its provider before a compaction. The provider writes
// each summary from the one before, so without a way out for what is done, a summary grows with every
// compaction until it fills the space the work needs.
import type { SessionAgentLookup } from "./session-agent.js";
import { namesLine, type SessionNamesReading } from "./session-names.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";

/** How many names of left-out things a summary keeps: the bound that lets the longest unused go. */
const INDEX_NAMES = 300;

/**
 * The state of the work, and an index of names for the rest. An instruction that dropped what is done
 * without keeping its name lost record IDs and paths the session went on to use.
 */
export const COMPACTION_INSTRUCTION = `Lervo gives this session back, right after this compaction, what it keeps outside the conversation: the owner's rules in full, this agent's own instructions, and the team with its IDs. Do not write those out again.

This conversation is compacted many times, and each summary is written from the one before. Copying the earlier summary and adding the new part makes it grow until it fills the space the work needs. So write two things: the state of the work as it stands now, and an index of names.

The state. What happened since the earlier summary goes in with every exact detail the next steps may use, as always. Go through the earlier summary item by item and decide each one again:
- Always keep, in full, however old and however long unused: the user's own words that still guide the work, word for word, with who said them; every promise and wait that is still open; every rule, limit, condition, and thing that must not be done that still holds. Never shorten one of these to a name. It leaves only when it was answered, done, or withdrawn.
- Keep, exact: every open piece of work, this agent's or another's, with its ID, where it stands, and the commits, branches, files, numbers with their counts, and decisions with their reasons that its next steps use; the command forms with their flags that worked, the traps, and the scripts, logs, temporary files, and measured numbers that open work has used.
- Move to the index: work that is finished, merged, closed, or given up; edits that are committed; how something was found, once its result is stated; details of a file, a record, or a decision that can be read again where they are; any other item that nothing since the earlier summary touched and no next step uses.
- Drop: a value, plan, or state that a newer one replaced; anything said a second time.
A summary that comes out about as long as a long earlier one was copied, not decided: go through it again.

The index. End the summary with a section "Index, latest used first": the names that the state does not hold, such as record IDs, commits, pull requests, branches, file and script paths. Each has at most six words on what it is. Join names of one subject in one entry; write IDs with their first 8 digits. Carry the earlier index over, move a name to the front when it was used since, and take it out when the state holds it. Keep about ${INDEX_NAMES} names: when there are more, the ones longest unused go. What goes is not lost: this session's transcript keeps every earlier summary word for word, and its path follows this one.

Say each fact once. Write notes, not sentences: no lead-ins, no bold. A section with nothing of its own gets one line.`;

/** What comes before the names Lervo kept itself: a summary alone lets some of them disappear. */
export const COMPACTION_NAMES = `Lervo counted the names below: this session used them before this stretch of the conversation, latest first. Look for each one in the state you wrote; put every one that is not there into the index, in this order, with its few words from the earlier summary.`;

/** Said in place of the names when their file is damaged, so the transcript shows the miss. */
export const COMPACTION_NAMES_UNREADABLE =
  "Lervo could not read the names it counted for this session (session_names_unreadable), so take the index from the conversation alone.";

/**
 * The instruction for a compaction of a session, or null. Only a session with an agent gets one:
 * its starts give back what the instruction names. A session whose agent is not known, and the
 * owner's own terminal, compact as their provider does alone. `names` are those the session used
 * before its last compaction, latest first; as many as the provider's answer has room for go along.
 */
export function compactionInstruction(
  provider: string,
  lookup: SessionAgentLookup,
  names: SessionNamesReading,
): string | null {
  const reading = knowledgeReading(provider);
  if (lookup.status !== "agent" || reading?.compactionTakesInstruction !== true) return null;
  if (names.status !== "read")
    return names.status === "absent"
      ? COMPACTION_INSTRUCTION
      : `${COMPACTION_INSTRUCTION}\n\n${COMPACTION_NAMES_UNREADABLE}`;
  const opening = `${COMPACTION_INSTRUCTION}\n\n${COMPACTION_NAMES}\n\n`;
  // The answer ends with a line break.
  const line = namesLine(names.kept.names, reading.contextCharacterLimit - opening.length - 1);
  return line === "" ? COMPACTION_INSTRUCTION : `${opening}${line}`;
}
