// The working line above the reply card: who works in the conversation and what each does (Lervo
// ADE rooms, "The working line").
import { groupedNames } from "./background-line";

/** One working agent: its name when the shown team names it, else null, and what it does. */
export interface WorkingAgent {
  readonly name: string | null;
  readonly activity: string;
}

/**
 * The working line: the lead's activity alone while only the lead works, as before, or each working
 * agent the shown team names, with what it does, on one line. An agent the team does not name yet
 * stays off the line until the list that names it arrives, so no entry ever reads as an activity
 * without its agent. On 2026-12-02 the owner saw "Thinking" with no name beside several working
 * agents, while the sidebar showed another project's team. When the line names no one, the lead's
 * activity reads alone, and the line is empty while the lead does not work. Past three agents, it
 * names the first two and how many more, as a group of marks does.
 */
export function workingLineOf(input: {
  readonly lead: WorkingAgent | null;
  readonly members: readonly WorkingAgent[];
  readonly named: (name: string, activity: string) => string;
  readonly list: (entries: readonly string[], more: number) => string;
}): string | null {
  const { lead, members, named, list } = input;
  if (members.length === 0) return lead?.activity ?? null;
  const entries = [lead, ...members].flatMap((agent) =>
    agent === null || agent.name === null ? [] : [named(agent.name, agent.activity)],
  );
  if (entries.length === 0) return lead?.activity ?? null;
  const { shown, more } = groupedNames(entries);
  return list(shown, more);
}
