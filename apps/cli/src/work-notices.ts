// The lines a conversation is told by the work records (ADR-0700). They go to the app at once, since a
// stopped agent says nothing a line could ride on; until an app asks for turns they wait for the
// session's next answer. No value is longer than the link takes: one that is ends the link.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import type { BackedName, ShownNextStep, WorkParty } from "@lervo/repository-knowledge";

import type { NoticeShown, WorkNotice } from "./work-link.js";

/** The most UTF-16 units one value of a line holds. The contract counts characters, which are fewer. */
export const NOTICE_VALUE_UNITS = 256;
/** The most lines one message carries (core-link contract). */
const NOTICES_AT_ONCE = 16;
/** The most values one line holds (core-link contract). */
const VALUES_OF_A_LINE = 16;

export interface WorkNoticeLine {
  readonly sessionId: string;
  readonly code: WorkNotice;
  readonly parameters: Readonly<Record<string, string>>;
  readonly createdAtMs: number;
}

/** The value, cut between characters with an ellipsis when it is too long. */
export function noticeValue(value: string): string {
  if (value.length <= NOTICE_VALUE_UNITS) return value;
  let kept = "";
  for (const character of value) {
    if (kept.length + character.length > NOTICE_VALUE_UNITS - 1) break;
    kept += character;
  }
  return `${kept}…`;
}

/**
 * What `work_mentions` carries (rule_5a63f674): `turn` set to `true`, which says the names were judged
 * in every message of the turn and not only in its last words (pli_6e2c6336), and `mention0` to
 * `mention14`, each the agent ID and the item ID of one backed name, in the order the turn first
 * named them. `turn` takes one of the line's 16 values, so 15 names fit. IDs only, never the words.
 * No `mention` at all says that every other agent the turn named is unbacked.
 */
export function mentionsShown(backed: readonly BackedName[]): NoticeShown {
  return {
    turn: "true",
    ...Object.fromEntries(
      backed
        .slice(0, VALUES_OF_A_LINE - 1)
        .map(({ agentId, itemId }, at) => [`mention${at}`, `${agentId} ${itemId}`]),
    ),
  };
}

/**
 * A party in a `work_next` value: an agent by its ID, a person as `-`, and Lervo as `lervo`, which
 * no agent ID can be. Until pli_ea026e37 Lervo read as `-`, and a conversation took work one of
 * Lervo's checks gave or holds for the person's.
 */
const shownParty = (party: WorkParty): string =>
  party.kind === "agent" ? party.agentId : party.kind === "lervo" ? "lervo" : "-";

/**
 * What `work_next` carries (ADR-0731): `next0` to `next15`, one per record the turn named as a next
 * step, in the order named. Each reads `<item> <requester> <holder> <title>`: the party that gave
 * the record and the party that holds it, then the record's title, which the value cuts with an
 * ellipsis past 256 units. The line holds what the conversation draws, so it is drawn whole when it
 * arrives. None at all says the turn named `none`.
 */
export function nextShown(next: readonly ShownNextStep[]): NoticeShown {
  return Object.fromEntries(
    next
      .slice(0, VALUES_OF_A_LINE)
      .map(({ itemId, requester, holder, title }, at) => [
        `next${at}`,
        `${itemId} ${shownParty(requester)} ${shownParty(holder)} ${title}`,
      ]),
  );
}

export class WorkNotices {
  private waiting: WorkNoticeLine[] = [];
  private write: ((line: string) => void) | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  add(sessionId: string, code: WorkNotice, shown: NoticeShown | undefined): void {
    const parameters = Object.fromEntries(
      Object.entries(shown ?? {}).map(([name, value]) => [name, noticeValue(value)]),
    );
    this.waiting.push({ sessionId, code, parameters, createdAtMs: this.now() });
    this.send();
  }

  /** From now on the app takes them by themselves. */
  sendWith(write: (line: string) => void): void {
    this.write = write;
    this.send();
  }

  private send(): void {
    if (this.write === null) return;
    const notices = this.waiting.splice(0);
    for (let at = 0; at < notices.length; at += NOTICES_AT_ONCE)
      this.write(
        JSON.stringify({ kind: "core.notices", notices: notices.slice(at, at + NOTICES_AT_ONCE) }),
      );
  }

  /** What rides the session's next answer, each line once. */
  lines(sessionId: string | undefined): HostedDecodedEvent[] {
    const own = this.waiting.filter((line) => line.sessionId === sessionId);
    this.waiting = this.waiting.filter((line) => line.sessionId !== sessionId);
    return own.map(({ code, parameters, createdAtMs }) => ({
      kind: "item",
      content: { kind: "lervo_notice", code, parameters },
      createdAtMs,
    }));
  }
}
