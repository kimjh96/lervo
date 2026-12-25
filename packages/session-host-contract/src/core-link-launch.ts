// The launch the core prepares for a hosted session and the session host runs, as the core link
// carries it in `core.result`.
import type { FromSchema } from "json-schema-to-ts";

import { providerIdSchema } from "./application-workspace-results.js";
import { textSchema } from "./core-link-owner-words.js";
import { identifierSchema } from "./primitives.js";
import { conversationModeSchema } from "./session.js";

/** The process a hosted session runs, as the provider's adapter prepared it. */
export const coreLaunchSchema = {
  title: "CoreLaunch",
  type: "object",
  additionalProperties: false,
  required: [
    "sessionId",
    "workspaceId",
    "conversationMode",
    "provider",
    "program",
    "arguments",
    "environment",
    "workingDirectory",
    "initialInput",
  ],
  properties: {
    sessionId: identifierSchema,
    workspaceId: identifierSchema,
    conversationMode: conversationModeSchema,
    provider: providerIdSchema,
    program: { type: "string", minLength: 1, maxLength: 4096 },
    arguments: { type: "array", maxItems: 256, items: { type: "string", maxLength: 262144 } },
    environment: {
      type: "object",
      maxProperties: 64,
      additionalProperties: { type: "string", maxLength: 32768 },
    },
    workingDirectory: { type: "string", minLength: 1, maxLength: 4096 },
    initialInput: { oneOf: [textSchema, { type: "null" }] },
    /** Variables the session host must not pass on from its own environment. */
    environmentRemove: {
      type: "array",
      maxItems: 64,
      items: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$" },
    },
    /** Whether `transcript.read` can read this session's provider transcript. */
    transcript: { type: "boolean" },
    /**
     * The lane's earlier session that this new session continues, because the earlier one's
     * provider record reached its bound (ADR-0821). The session host carries that session's
     * conversation index to this one.
     */
    continues: identifierSchema,
  },
} as const;

export type CoreLaunch = FromSchema<typeof coreLaunchSchema>;
