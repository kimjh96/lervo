// One reply on its way to the agent: what it carries, how far it got, and what that means for it. The
// order replies go in is the outbox's.
import type { ImageMark } from "@lervo/session-host-contract";

import type { AttachedFile, PreparedImage } from "../../../ports";
import { attachedFiles } from "./message-files";
import type { HeldReply } from "./held-replies";
import { fileAt } from "./kept-files";
import type { Kept, LentImages } from "./kept-images";
import { newMessageNumber } from "./message-number";

/** What a reply takes out of the card, and what goes back into it when the reply does. */
export interface CardContent {
  readonly words: string;
  readonly images: readonly PreparedImage[];
  readonly files: readonly AttachedFile[];
}

/** A message as the agent receives it, as the card holds it: the paths at its end are files. */
export function cardOf(message: string, images: readonly PreparedImage[]): CardContent {
  const { text, paths } = attachedFiles(message);
  return { words: text, images, files: paths.map((path) => fileAt(path)) };
}

/** A reply that left the card, until the conversation shows the session's own copy of it. */
export interface OutgoingReply {
  /** Names the reply's row, also once the session's copy stands in it. */
  readonly key: string;
  /** Its number, where the session host takes one; a retry gives it another. */
  readonly messageId: string | undefined;
  /** The message as the agent receives it. */
  readonly text: string;
  /** Its images as its row shows them. */
  readonly marks: readonly ImageMark[];
  readonly card: CardContent;
  /** How many images it left the card with, also when the app ended and kept fewer. */
  readonly images: number;
  /** Where those it still has are stored. */
  readonly kept: readonly Kept[];
  /** Whether they are, once the Mac has answered. */
  readonly stored: Promise<boolean>;
  /** Whether the app ended and could not read the images it kept for it. */
  readonly unread: boolean;
  /** Whether the Mac refused to keep its images, so they would not outlast the app. */
  readonly unkept: boolean;
  /** When it left the card, which no other of the conversation's replies on their way shares. */
  readonly sentAtMs: number;
  /** By when its agents, or some of them, had it: no copy of it is stamped later. Null before. */
  readonly reachedAtMs: number | null;
  /** Whether the app ended while it was on its way, so it is asked after instead of sent. */
  readonly held: boolean;
  /**
   * Whether the person sent it from the card before the session host said what became of it, so it
   * goes on once nobody turns out to have it.
   */
  readonly goesOn: boolean;
  /** Everyone a reply that mentions agents goes to, in order, once that is known. */
  readonly to: readonly string[];
  /** Those of them that have it. */
  readonly has: readonly string[];
  /** Waits behind another, is on its way, reached some of the agents, or reached them all. */
  readonly stage: "waiting" | "going" | "partly" | "sent";
  /** Why it is `partly` there. */
  readonly cause: ReturnCause | null;
  /** Whether the session's copy of it arrived, or stands above what is read of the session. */
  readonly landed: boolean;
}

/**
 * Why replies came back: a send that failed, what the session host said of one held before, or one
 * before them that reached only some of its agents.
 */
export type ReturnCause =
  | { readonly kind: "failed"; readonly failure: unknown }
  | { readonly kind: "unsure" }
  | { readonly kind: "not_sent" }
  | { readonly kind: "behind" };

/** Replies that came back, in the order they were sent, until the card takes them. */
export interface ReturnedReplies {
  readonly replies: readonly OutgoingReply[];
  readonly cause: ReturnCause;
}

/** What the card takes back: the replies, and where their images are still stored. */
export interface TakenBack extends ReturnedReplies {
  readonly lent: readonly LentImages[];
}

/** Whether the outbox still has something to do for a reply: hear its answer, or see it land. */
export const unsettled = (reply: OutgoingReply): boolean =>
  !(reply.landed && reply.stage === "sent");

/** The code of replies whose images did not come back. */
export const IMAGES_LOST = "reply_images_lost";

/** How many of a reply's images are gone: those the app did not keep, or cannot read, after it ended. */
export const lostImages = ({ images, card }: OutgoingReply): number => images - card.images.length;

/** The agents that have a reply. The first it went to has it when its copy arrived unanswered. */
export const holders = (reply: OutgoingReply): readonly string[] =>
  reply.landed && reply.has.length === 0 ? reply.to.slice(0, 1) : reply.has;

/**
 * Whether everyone a reply goes to has it. One that names nobody goes to the lead, and its copy says
 * so. A first instruction that the lead has goes to others the core has not named yet.
 */
export const reachedAll = (reply: OutgoingReply): boolean =>
  reply.to.length === 0
    ? reply.landed && reply.has.length === 0
    : reply.to.every((id) => holders(reply).includes(id));

/** The agents that may not have a reply, in the order it goes to them. */
export const lacking = ({ to, has }: OutgoingReply): readonly string[] =>
  to.filter((agentId) => !has.includes(agentId));

/**
 * Whether a reply comes back with the one before it. One that some agents have never does, and one
 * held when the app ended is first asked after when the one before it is already with some.
 */
export const comesBack = (reply: OutgoingReply, partly: boolean): boolean =>
  reply.stage === "waiting" && reply.has.length === 0 && !(partly && reply.held);

/** A reply the app held when it ended, as it waits to be asked after. */
export function outgoing(held: HeldReply): OutgoingReply {
  return {
    ...held,
    key: replyKey(),
    marks: [],
    stored: Promise.resolve(true),
    unread: false,
    unkept: false,
    card: cardOf(held.text, []),
    held: true,
    reachedAtMs: null,
    goesOn: false,
    stage: "waiting",
    cause: null,
    // An agent that has it keeps its copy, so the conversation shows that one alone.
    landed: held.has.length > 0,
  };
}

/** A new reply's row key. It holds no colon, which names a joined agent's session in an item ID. */
export const replyKey = (): string => `sending_${newMessageNumber()}`;
