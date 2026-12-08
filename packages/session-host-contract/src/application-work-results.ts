/**
 * The result of `work.read` (work records, "A name that shows a hand-over"): the work record a
 * backed `@Name` in an agent's message, or a next step, went with, for the ADE's popover. It holds IDs, the record's
 * title and finishing condition, and how the sender's change and the record stand; never message
 * text.
 */
import type { FromSchema } from "json-schema-to-ts";

import { identifierSchema } from "./primitives.js";

const commitSchema = {
  anyOf: [{ type: "string", pattern: "^[a-f0-9]{7,64}$" }, { type: "null" }],
} as const;

export const workReadResultSchema = {
  title: "WorkReadResult",
  type: "object",
  required: ["work"],
  properties: {
    work: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          required: [
            "itemId",
            "fromAgentId",
            "toAgentId",
            "title",
            "doneWhen",
            "kind",
            "commit",
            "status",
            "statusAgentId",
            "statusCommit",
          ],
          properties: {
            itemId: identifierSchema,
            /** The agent that gave the work; null when a person or Lervo did. */
            fromAgentId: { anyOf: [identifierSchema, { type: "null" }] },
            /** The agent the work went to; null when a person or Lervo holds it. */
            toAgentId: { anyOf: [identifierSchema, { type: "null" }] },
            title: { type: "string", maxLength: 2_000 },
            /** Only for new work and a review. */
            doneWhen: { anyOf: [{ type: "string", maxLength: 2_000 }, { type: "null" }] },
            /** What the sender's change was; `other` when it is not known. */
            kind: {
              enum: [
                "new_work",
                "review",
                "done",
                "sent_back",
                "approved",
                "question",
                "answer",
                "handed",
                "other",
              ],
            },
            commit: commitSchema,
            /** How the record stands now. */
            status: {
              enum: [
                "open",
                "done",
                "dropped",
                "approved",
                "sent_back",
                "waits",
                "taken",
                "answered",
              ],
            },
            /** Whose move it is, for `open` and `waits`. */
            statusAgentId: { anyOf: [identifierSchema, { type: "null" }] },
            statusCommit: commitSchema,
          },
        },
      ],
    },
  },
} as const;

export type WorkReadResult = FromSchema<typeof workReadResultSchema>;
