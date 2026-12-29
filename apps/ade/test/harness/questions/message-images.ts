// The images of a turn that went to two agents, in the questions harness: each session keeps its own
// copy, so a bubble must read its image from the session its message is in (Lervo ADE sessions,
// "Images in a message").
import type { ConversationItem } from "@lervo/session-host-contract";

import { LEAD_LANE } from "../../../src/features/conversation/model/questions";
import { owner } from "./scenes";

const WIDTH = 64;
const HEIGHT = 48;
/** The image each session keeps, by the session's lane. */
const KEPT: ReadonlyMap<string, string> = new Map([
  [LEAD_LANE, "img_lead"],
  ["ses_sena", "img_sena"],
]);

/** The owner's message with the image `lane` keeps, under the identifier its session gives it. */
export function pictured(lane: string, ms: number, text: string): ConversationItem {
  const itemId = lane === LEAD_LANE ? "pictured" : `${lane}:pictured`;
  const images = [
    { mediaType: "image/png", imageId: KEPT.get(lane), width: WIDTH, height: HEIGHT },
  ];
  return { ...owner(ms, text), itemId, images } as ConversationItem;
}

/** Reads an image as the session host does: only from the session that keeps it. */
export function readImage(imageId: string, lane: string): Promise<string> {
  if (KEPT.get(lane) !== imageId) return Promise.reject(new Error("image_not_found"));
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  return Promise.resolve(canvas.toDataURL("image/png"));
}
