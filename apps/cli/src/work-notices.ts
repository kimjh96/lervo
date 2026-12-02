// The lines a conversation is told by the work records (ADR-0700). They go to the app at once, since a
// stopped agent says nothing a line could ride on; until an app asks for turns they wait for the
// session's next answer. No value is longer than the link takes: one that is ends the link.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { NoticeShown, WorkNotice } from "./work-link.js";

/** The most UTF-16 units one value of a line holds. The contract counts characters, which are fewer. */
export const NOTICE_VALUE_UNITS = 256;
/** The most lines one message carries (core-link contract). */
const NOTICES_AT_ONCE = 16;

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
