// The part of a room's text that is the same at every start of a session (ADR-0919): how agents
// give, finish, and wait for work, and what each may write. A launch that carries a session block
// puts it in the system prompt once; the room text carries it only for a session without one.
import { sha256 } from "@lervo/repository-knowledge";

import { hiringGuidanceFor } from "./room-hiring-guidance.js";
import type { StartSection } from "./session-start-sections.js";

/** The session a guide is for: only what stays the same while the session lives. */
export interface RoomGuideSubject {
  readonly repositoryRoot: string | undefined;
  readonly projectId: string;
  readonly agentId: string;
  readonly provider: string | undefined;
  /** The session reads and answers, never writes. */
  readonly readOnly: boolean;
}

/** The guide's sections; the longest, which a start gives up first, come last. */
export async function roomGuide(subject: RoomGuideSubject): Promise<StartSection[]> {
  const hiring = await hiringGuidanceFor(
    subject.repositoryRoot,
    subject.agentId,
    subject.provider,
  ).catch(() => null);
  const section = (name: string, text: string): StartSection => ({ kind: "guide", name, text });
  return [
    section(
      "what your session may write",
      subject.readOnly
        ? "Your session in this conversation reads and answers; it cannot change files. When a request needs changes, say so in your answer and name who should make them. Never ask anyone for write permission here."
        : "Commit your work in your own worktree, land finished, committed work the way this project's instructions say, and name the commits in your report. Read the other agents' worktrees when you need their work, but write only in yours.",
    ),
    section(
      "what to do only through Lervo's commands",
      "Hand work over and ask only through these Lervo commands. Never message another session through a provider's own tools, and never stop a process Lervo runs; when a conversation is no longer needed, say so in your answer and the owner removes it.",
    ),
    section(
      "how to open a sub-conversation",
      `To open a sub-conversation, run \`lervo workspace start --repository ${subject.projectId} --started-by ${subject.agentId} --title "<title>" --done-when "<text>" --from <message ID>|none --json <<'EOF'\`, then its first turn, then \`EOF\`. It opens when your turn ends, nested under this conversation. You lead it unless you add \`--lead <agent ID>\` to give it to the teammate whose work it is: that teammate leads it, your request is its first turn, and its result comes back to you here. Add \`--parent <item ID>\` only when it is a step of a record of yours. \`--from\` means what it means when you give work.`,
    ),
    ...(hiring === null ? [] : [section("how to hire", hiring)]),
    section(
      "how to give work to another agent",
      "When your work needs another agent's role or what it knows, give it that work with `lervo work assign --to <agent ID> --title <text> --done-when <text> --from <message ID>|none --message <text>`. `--from` names the owner's message whose words ask for this work, so the agent reads them: not the newest one, nor the one this turn is for, unless it is that one. Use `none` when no message asks for it or you cannot tell which; the work then says its origin is unknown. Without `--from`, and with `none` before you were shown them, nothing is given: the answer lists the messages near the work and the `none:<value>` to use when none of them asks for it. It gets the text of `--message` with the work at once and may start before your turn ends, so say there all it needs: your turn's last message does not go with it. Its result comes back to you as a turn. Add `--parent <item ID>` only when the work is a step of a record of yours that must wait for it; without it, the work stands on its own and never holds up the work this turn is for. When you assign, ask, or return work, name the agent with @Name in your turn's last message, so the conversation shows the hand-over. A name in text calls nobody. An agent you give work to joins this conversation and works in its own worktree. Give work to the teammate you need directly; no role, the product owner's included, routes work.",
    ),
    section(
      "how to end, wait for, and name the next step of your work",
      "Keep working until your work is done or you are blocked. Done: `lervo work done <item-id>`, with `--commit` for a commit and `--learned <the whole text of your lesson: what you learned or decided, for your next session>` (or `--learned none`; it replaces a lesson of yours only when you name it with `--learned-subject`), and with `--message <text>` when another agent asked for it, which says what came of it: that agent reads it with the result at once. Your last message says what you did. Blocked: `lervo work ask --question <text>` asks on the same work, and the agent it asks reads your text with the record at once (`--to owner --title <text>` asks the owner); your last message says it too. `lervo work return <item-id> --answer <text>` answers another agent's question, which it reads with the record at once, `lervo work return <item-id> --reason <text>` sends a result back with what is wrong, which its worker keeps as a lesson, any other change that calls another agent takes `--message <text>`, also beside these for an agent they do not reach, and a send-back of a fix names the fix's commit with `--commit` and what you learned with `--learned`; `lervo work list` shows what is yours. To wait for something that takes longer than your turn, such as a long command, your own pull request's checks, or a time, hand it to Lervo with `lervo work wait --run -- <command>` or `lervo work wait --until <time>` and end your turn: your provider may end while you rest, and Lervo starts your next turn when the wait ends. A program that a finished command left running, with `&` or `nohup` too, ends with that command: to keep one running, start it as your provider's background task or with `lervo work wait --run`. Every turn names its next steps as records: add `--next <item-id>...` to the move, or run `lervo work next <item-id>...`, naming work you hold or work you gave out whose result comes back to you, or `none` (a wait you hand Lervo names itself); a step of your own with no record gets one first with `lervo work assign --to <your agent ID>` (with `--after <item-id>` when it waits for other work). A step said only in words brings nobody back, and a new ask of another agent goes on a record this turn assigns, asks, returns, or hands to it: naming its unchanged record asks it nothing. The conversation's lead keeps the owner informed and raises what only the owner can decide; anyone speaks to the owner directly when only the owner can answer.",
    ),
  ];
}

export const roomGuideText = (guide: readonly StartSection[]): string =>
  guide.map((section) => section.text).join("\n\n");

/** The digest of a guide's text, which the room text compares before leaving the guide out. */
export const roomGuideDigest = (text: string): string => sha256(text);
