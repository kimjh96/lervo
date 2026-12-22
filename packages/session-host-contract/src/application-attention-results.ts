/**
 * The result of `attention.read` (operating attention, "In the application"): what only a person
 * can solve on this host or in the project's repository, for the ADE's sidebar footer. It holds
 * codes, paths, and names, never a sentence: the interface says each code from its own catalog.
 */
import type { FromSchema } from "json-schema-to-ts";

import { codeSchema } from "./primitives.js";

const nullableText = (maxLength: number) =>
  ({ anyOf: [{ type: "string", minLength: 1, maxLength }, { type: "null" }] }) as const;

export const attentionReadResultSchema = {
  title: "AttentionReadResult",
  type: "object",
  required: ["items", "unread"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "code", "path", "name", "command", "reason"],
        properties: {
          /** Tells one item from another of the same code; it says nothing to a person. */
          id: { type: "string", minLength: 1, maxLength: 256 },
          code: codeSchema,
          /** The file or folder to act on: relative to the repository root, or absolute. */
          path: nullableText(4_096),
          /** The program or provider the item is about. */
          name: nullableText(256),
          /** The command that solves it, exactly as a person runs it. */
          command: nullableText(1_024),
          /** What tells two next steps of one code apart. */
          reason: { anyOf: [codeSchema, { type: "null" }] },
        },
      },
    },
    /** The codes that could not be checked: whether they hold is not known. */
    unread: { type: "array", items: codeSchema },
  },
} as const;

export type AttentionReadResult = FromSchema<typeof attentionReadResultSchema>;
