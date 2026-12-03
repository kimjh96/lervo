// `lervo workspace sweep`: the owner's side of closing finished conversations (ADR-0700).
// `acknowledge` marks every removal so far seen, which clears the `conversations_cleaned` item
// and the ADE's footer line until the next removal.
import { parseArgs } from "node:util";

import {
  acknowledgeConversationCleanup,
  conversationCleanupReportPath,
} from "./conversation-cleanup-report.js";
import type { CliIo } from "./types.js";

export const workspaceSweepUsage = `  lervo workspace sweep acknowledge [--json]`;

const ACKNOWLEDGED_TEXT = {
  acknowledged: "Marked the removed conversations seen.",
  absent: "Lervo has closed no conversation on this host.",
  unreadable:
    "Lervo cannot read conversation-cleanup.json, so it changed nothing. Look at the file, then remove it.",
} as const;

export async function runWorkspaceSweepCommand(args: string[], io: CliIo): Promise<number> {
  const [action, ...rest] = args;
  const { values } = parseArgs({
    args: rest,
    strict: true,
    options: { json: { type: "boolean" } },
  });
  if (action !== "acknowledge") throw new Error("The workspace sweep action is invalid.");
  const status = await acknowledgeConversationCleanup(conversationCleanupReportPath());
  if (values.json) io.stdout(`${JSON.stringify({ schemaVersion: 1, status })}\n`);
  else io.stdout(`${ACKNOWLEDGED_TEXT[status]}\n`);
  return status === "unreadable" ? 1 : 0;
}
