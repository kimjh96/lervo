import { RequestFailure, type SessionHost } from "../../../ports";
import { dataUrl } from "./data-url";

/**
 * Reads by identity that a conversation's cards ask the session host for: a message's image, and
 * a sent message's outcome and text. They depend on no window, so they stay apart from the
 * controller that keeps one.
 */

/** A session's image as a data URL the browser can draw. */
export async function readSessionImage(
  client: SessionHost,
  sessionId: string,
  imageId: string,
): Promise<string> {
  const answer = await client.request({ kind: "image.read", sessionId, imageId });
  if (answer.kind !== "image.data") throw new RequestFailure("answer_unexpected");
  return dataUrl(answer.mediaType, answer.data);
}

/** Whether a sent message was written, returned, or absent, or the host cannot tell. */
export async function checkSentMessage(
  client: SessionHost,
  messageId: string,
): Promise<"written" | "returned" | "unknown" | "absent"> {
  const answer = await client.request({ kind: "message.check", messageId });
  if (answer.kind !== "message.checked") throw new RequestFailure("answer_unexpected");
  return answer.outcome;
}

/** A sent message's text. */
export async function readSentMessage(client: SessionHost, messageId: string): Promise<string> {
  const answer = await client.request({ kind: "message.read", messageId });
  if (answer.kind !== "message.text") throw new RequestFailure("answer_unexpected");
  return answer.text;
}
