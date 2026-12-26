/**
 * The core link's read of the provider's own transcript of a workspace's session: the request a
 * session host pages it with, and the page that answers it.
 */
import { epochMillisecondsSchema, identifierSchema } from "./primitives.js";
import { decodedContentSchema } from "./core-link-decoded.js";
import { request, requestIdSchema } from "./core-link-request.js";

/** A point of a transcript a read may start after; only the core that gave it reads it. */
const transcriptMarkSchema = { type: "string", minLength: 1, maxLength: 8192 } as const;

/**
 * A page of the provider's own transcript of a workspace's session, which the session host
 * rebuilds the native conversation's index from. The session host sends it only for a launch the
 * core marked with `transcript`, so an older core never receives it.
 *
 * `resume` and `after` go only to a core that advertises `transcript.resume` (ADR-0824). With
 * `resume`, the last page says where a later read may start; with `after`, a mark a last page gave,
 * the read starts right after it and `offset` counts from there.
 */
export const transcriptReadRequestSchema = request(
  "TranscriptReadRequest",
  "transcript.read",
  {
    workspaceId: identifierSchema,
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 500 },
    /** As `decoder.open`'s `peerOrigin`, for the items of the page. */
    peerOrigin: { type: "boolean" },
    /** As `decoder.open`'s `peerSender`, for the items of the page. */
    peerSender: { type: "boolean" },
    /** As `decoder.open`'s `heldAnswers`, for the items of the read and its resume counts. */
    heldAnswers: { type: "boolean" },
    /**
     * A session the workspace ran before, read instead of its session: the one a launch named in
     * `continues`, whose index the session host carries (ADR-0821). An older core refuses it.
     */
    sessionId: identifierSchema,
    resume: { type: "boolean" },
    after: transcriptMarkSchema,
  },
  ["workspaceId", "offset", "limit"],
);

/** Answers `transcript.read`: complete items, oldest first, and whether the transcript ended. */
export const transcriptPageResponseSchema = {
  title: "TranscriptPageResponse",
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "items", "complete"],
  properties: {
    kind: { type: "string", enum: ["transcript.page"] },
    id: requestIdSchema,
    items: {
      type: "array",
      maxItems: 500,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["content", "createdAtMs"],
        properties: { content: decodedContentSchema, createdAtMs: epochMillisecondsSchema },
      },
    },
    complete: { type: "boolean" },
    /**
     * On the last page of a read that asked with `resume`: the latest point the read may start
     * after, and how many of the read's items lie before it. The items after it may still change,
     * such as a message whose turn is not yet known to be over, so a later read gives them again.
     * None when the provider's reader marks nothing.
     */
    resume: {
      type: "object",
      additionalProperties: false,
      required: ["after", "settled"],
      properties: {
        after: transcriptMarkSchema,
        settled: { type: "integer", minimum: 0 },
      },
    },
    /** The request's `after` no longer names a point of the transcript; the page holds nothing. */
    afterLost: { type: "boolean", enum: [true] },
  },
} as const;
