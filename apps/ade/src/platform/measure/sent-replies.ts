// A reply on its way, and one that mentions agents who have to join first (ADE craft rules, 17).
// The scripted core holds a reply by the words it begins with, as on a busy Mac
// (`session-host/examples/interface/decoder.rs`). With a team (`capture-window.mjs --core
// with-team`), Mina joins with the reply and answers it, and Theo's provider is missing
// (`session-host/examples/interface/team.rs`).

import { attach, cardAlert, cardHolds, press } from "./card";
import {
  atRest,
  edges,
  HISTORY,
  LOG,
  openWorkspace,
  replyField,
  type Report,
  startScreenIn,
  waitFor,
  type WindowSize,
} from "./page";
import { words } from "./words";

/** Held before it reaches the provider (`HELD_SEND`). */
const HELD = "Send this while the Mac is busy, and say when the build is done.";
/** The scripted agent that joins with a reply, and the one whose provider is missing. */
const JOINS = "@Mina";
const CANNOT_JOIN = "@Theo";
/** What a reply asks beside whom it mentions. */
const ASKED = "compare the two pictures and say which one reads better.";

const log = () => document.querySelector<HTMLElement>(LOG);
/** How often the log shows `asked`. */
const times = (asked: string) => (log()?.innerText ?? "").split(asked).length - 1;
/** The pictures the log has drawn. */
const drawn = () =>
  [...document.querySelectorAll<HTMLImageElement>(`${LOG} img`)].filter(
    (image) => image.naturalWidth > 0,
  ).length;

/**
 * The words over the reply card that say the reply is on its way, as they are drawn: the line's
 * status element only names who works, and its hidden copies only measure which words fit.
 */
const sending = () =>
  [...document.querySelectorAll<HTMLElement>("main span")].find(
    (span) =>
      span.childElementCount === 0 &&
      span.closest('[aria-hidden="true"]') === null &&
      span.textContent.includes(words("conversation.activity.sending")),
  ) ?? null;

async function inConversation(size: WindowSize): Promise<void> {
  await startScreenIn(size);
  await openWorkspace(HISTORY);
  await replyField();
  await atRest();
}

/** What the conversation and its card show of a reply that asks `asked`. */
async function told(asked: string): Promise<Report> {
  return {
    windowWidth: innerWidth,
    log: edges(log()),
    shown: times(asked),
    drawn: drawn(),
    ...(await cardHolds()),
  };
}

/** A reply that has not reached the agent yet. */
export async function replySending(size: WindowSize): Promise<Report> {
  await inConversation(size);
  await press(HELD);
  await waitFor(sending);
  await atRest();
  return { ...(await told(HELD)), line: sending()?.innerText ?? "" };
}

/** Sends a reply with two pictures and a file that mentions `whom`. */
async function mention(whom: string, size: WindowSize): Promise<void> {
  await inConversation(size);
  await attach();
  await press(`${whom} ${ASKED}`);
}

/** The reply with its two pictures, and the answer of the agent that joined with it. */
const answered = () => waitFor(() => (times(ASKED) >= 2 && drawn() >= 2 ? true : null));

/** A reply with pictures that an agent joined with and answered with its words. */
export async function joinedImages(size: WindowSize): Promise<Report> {
  await mention(JOINS, size);
  await answered();
  await atRest();
  return told(ASKED);
}

/** A reply whose only agent could not join: it is back in the card, with why. */
export async function joinRefused(size: WindowSize): Promise<Report> {
  await mention(CANNOT_JOIN, size);
  await waitFor(cardAlert);
  await atRest();
  return told(ASKED);
}

/** A reply that one of its two agents has, and the other could not join for. */
export async function joinPartly(size: WindowSize): Promise<Report> {
  await mention(`${JOINS} and ${CANNOT_JOIN}`, size);
  await waitFor(cardAlert);
  await answered();
  await atRest();
  return told(ASKED);
}
