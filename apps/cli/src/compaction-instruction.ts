// ADR-1073: what a hosted agent's session tells its provider before a compaction. The provider writes the
// summary, and the next request carries it again uncached. Without a word from Lervo, a summary
// repeats what Lervo gives back at the start that follows, and what an earlier section already says.
import type { SessionAgentLookup } from "./session-agent.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";

/**
 * It asks for fewer words, never for fewer facts: an instruction that asked to leave out what a
 * file or a record holds lost facts the session went on to use.
 */
export const COMPACTION_INSTRUCTION = `Lervo gives this session back, right after this compaction, what it keeps outside the conversation: the owner's rules in full, this agent's own instructions, the team with its IDs, and this agent's work records. \`lervo work list --json\` reads each open record again with its full ID, title, done-when text, and what it waits for.

Make this summary shorter by saying each thing once and in fewer words, never by leaving out something later work may need.
- Say each fact in one section only. Where another section needs it, refer to it in a few words.
- Do not write out again the text of an owner rule, this agent's instructions, the team list, or a record's title and done-when text. The record's ID and where its step stands are enough.
- Write notes, not sentences: no lead-ins, no bold, no restating of a heading. A section with nothing of its own to add gets one line.
- Rewrite what comes from an earlier summary the same way, fact by fact, so that none is lost. Drop only finished work that nothing open refers to.
- Keep exact, even when it looks minor: every ID, commit, pull request, branch, file, script, and log path that open work uses or that shows how something was measured; each command form with the flags that worked; each measured number with its count; each limit, wait, promise, and thing that must not be done.
- Keep the user's own words that still guide the work word for word, with who said them.`;

/**
 * The instruction for a compaction of a session, or null. Only a session with an agent gets one:
 * its starts give back what the instruction names. A session whose agent is not known, and the
 * owner's own terminal, compact as their provider does alone.
 */
export function compactionInstruction(provider: string, lookup: SessionAgentLookup): string | null {
  return lookup.status === "agent" &&
    knowledgeReading(provider)?.compactionTakesInstruction === true
    ? COMPACTION_INSTRUCTION
    : null;
}
