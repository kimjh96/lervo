// `lervo workspace sweep`: the owner's side of closing finished conversations (ADR-0700).
// `acknowledge` marks every removal so far seen, which clears the `conversations_cleaned` item
// and the ADE's footer line until the next removal. It marks the reports of damaged launch-record
// files seen with them (ADR-0869): one command says the owner has read what Lervo did.
import { parseArgs } from "node:util";

import {
  acknowledgeConversationCleanup,
  conversationCleanupReportPath,
} from "./conversation-cleanup-report.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-place.js";
import { acknowledgeSetAsideReports } from "./hosted-launch-restores.js";
import type { CliIo } from "./types.js";

export const workspaceSweepUsage = `  lervo workspace sweep acknowledge [--json]`;

const ACKNOWLEDGED_TEXT = {
  acknowledged: "Marked the removed conversations seen.",
  absent: "Lervo has closed no conversation on this host.",
  unreadable:
    "Lervo cannot read conversation-cleanup.json, so it changed nothing. Look at the file, then remove it.",
} as const;

const LAUNCH_RECORDS_TEXT = {
  acknowledged: "Marked the report of damaged launch records seen.",
  absent: null,
  failed: "Lervo could not mark the report of damaged launch records seen, so it shows again.",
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
  const launchRecords = await acknowledgeSetAsideReports(hostedLaunchRecordsPath()).catch(
    () => "failed" as const,
  );
  const lines = [ACKNOWLEDGED_TEXT[status], LAUNCH_RECORDS_TEXT[launchRecords]];
  if (values.json) io.stdout(`${JSON.stringify({ schemaVersion: 1, status, launchRecords })}\n`);
  else io.stdout(`${lines.filter((line) => line !== null).join("\n")}\n`);
  return status === "unreadable" || launchRecords === "failed" ? 1 : 0;
}
