// `lervo knowledge freshness suspects|confirm` (ADR-0716): the living documents a change made
// suspect, and the agent's statement that one still holds. A confirmation is bound to the calling
// session and the document hash; it is the agent's statement, which nothing verifies.
import { relative, resolve } from "node:path";

import {
  confirmDocumentFreshnessSuspicion,
  documentFreshnessReasonText,
  listOpenDocumentFreshnessSuspicions,
  sha256,
  type DocumentFreshnessConfirmationTurn,
} from "@lervo/repository-knowledge";

import { confirmationTurnOf } from "./knowledge-freshness-open-turn.js";
import { knowledgeCommandIdentity } from "./knowledge-session-identity.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

type Write = (value: unknown, text: string) => void;

function formatSuspects(
  open: NonNullable<Awaited<ReturnType<typeof listOpenDocumentFreshnessSuspicions>>>,
): string {
  if (open.length === 0) return "No living document is suspect.\n";
  const lines = open.map(({ document, enforcementPoint }) => {
    const reasons = document.reasons
      .map(
        (reason) =>
          `${reason.line > 0 ? `:${reason.line} ` : ""}${documentFreshnessReasonText(reason, "the change")}`,
      )
      .join("; ");
    const state = document.settlement?.settlement ?? "open";
    return `${document.documentPath}  ${state} (${enforcementPoint})  ${reasons}`;
  });
  return `${lines.join("\n")}\n`;
}

/** A confirmation whose turn change could not be checked, with the reason code first. */
function uncheckedTurn(documentPath: string, reasonCode: string): string {
  return `[${reasonCode}] Lervo could not check this turn's change, so ${documentPath} has no known suspicion to confirm; the turn end, else the resident, checks it.`;
}

const UNREADABLE = "[freshness_suspicions_unreadable] Lervo could not read the recorded suspicions";

export async function runFreshnessSuspicionAction(
  action: "suspects" | "confirm",
  positionals: readonly string[],
  root: string,
  now: Date,
  write: Write,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(root);
  if (action === "suspects") {
    if (positionals.length > 0) throw new Error("Freshness suspects takes no path.");
    const open = await listOpenDocumentFreshnessSuspicions(evidenceRoot);
    if (open === null)
      throw new Error(`${UNREADABLE}, so it is unknown which living documents are suspect.`);
    write({ schemaVersion: 1, suspects: open }, formatSuspects(open));
    return 0;
  }
  if (positionals.length !== 1)
    throw new Error("Freshness confirm requires exactly one document path.");
  const documentPath = relative(executionRoot, resolve(root, positionals[0]!))
    .split("\\")
    .join("/");
  const identity = await knowledgeCommandIdentity(environment);
  const confirm = (turn?: DocumentFreshnessConfirmationTurn) =>
    confirmDocumentFreshnessSuspicion({
      root: executionRoot,
      stateRoot: evidenceRoot,
      documentPath,
      sessionDigest: identity.status === "agent" ? sha256(identity.providerSessionId) : null,
      ...(turn === undefined ? {} : { turn }),
      now,
    });
  let result = await confirm();
  // Without a recorded suspicion, the calling turn's own change may raise one only `Stop` records.
  const turn =
    result.status === "not_suspect" || result.status === "suspicions_unreadable"
      ? await confirmationTurnOf({ evidenceRoot, executionRoot }, environment, now)
      : undefined;
  if (typeof turn === "string") throw new Error(uncheckedTurn(documentPath, turn));
  if (turn !== undefined) result = await confirm(turn);
  if (result.status === "turn_unchecked")
    throw new Error(uncheckedTurn(documentPath, result.reasonCode));
  if (result.status === "not_suspect")
    throw new Error(`${documentPath} has no open freshness suspicion.`);
  if (result.status === "suspicions_unreadable")
    throw new Error(`${UNREADABLE}, so it is unknown whether ${documentPath} is suspect.`);
  if (result.status === "document_missing")
    throw new Error(`${documentPath} cannot be read, so it cannot be confirmed.`);
  write(
    { schemaVersion: 1, documentPath, ...result },
    `Confirmed ${documentPath} still holds (${result.documentHash.slice(0, 19)}).\n`,
  );
  return 0;
}
