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

import { CommandFailure, CommandUsageError } from "./command-error-output.js";
import { confirmationTurnOf } from "./knowledge-freshness-open-turn.js";
import { knowledgeCommandIdentity } from "./knowledge-session-identity.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** What the agent reads when its confirmation could not say what the paths behind it held. */
const CONFIRMED_PATHS_TEXT: Record<"recorded" | "unreadable", string> = {
  recorded: "",
  unreadable:
    "confirmed_paths_unreadable: Lervo could not read what the paths behind it hold. The confirmation is kept, and the background may ask about this document again.\n",
};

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

/** A confirmation whose turn change could not be checked, under its reason code. */
function uncheckedTurn(documentPath: string, reasonCode: string): CommandFailure {
  return new CommandFailure(
    reasonCode,
    `Lervo could not check this turn's change, so ${documentPath} has no known suspicion to confirm; the turn end, else the resident, checks it.`,
  );
}

/** The recorded suspicions could not be read, so what `unknown` names is not known. */
function unreadableSuspicions(unknown: string): CommandFailure {
  return new CommandFailure(
    "freshness_suspicions_unreadable",
    `Lervo could not read the recorded suspicions, so it is unknown ${unknown}.`,
  );
}

export async function runFreshnessSuspicionAction(
  action: "suspects" | "confirm",
  positionals: readonly string[],
  root: string,
  now: Date,
  write: Write,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (action === "suspects" && positionals.length > 0)
    throw new CommandUsageError("Freshness suspects takes no path.");
  if (action === "confirm" && positionals.length !== 1)
    throw new CommandUsageError("Freshness confirm requires exactly one document path.");
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(root);
  if (action === "suspects") {
    const open = await listOpenDocumentFreshnessSuspicions(evidenceRoot);
    if (open === null) throw unreadableSuspicions("which living documents are suspect");
    write({ schemaVersion: 1, suspects: open }, formatSuspects(open));
    return 0;
  }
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
  if (typeof turn === "string") throw uncheckedTurn(documentPath, turn);
  if (turn !== undefined) result = await confirm(turn);
  if (result.status === "turn_unchecked") throw uncheckedTurn(documentPath, result.reasonCode);
  if (result.status === "not_suspect")
    throw new CommandFailure(
      "freshness_not_suspect",
      `${documentPath} has no open freshness suspicion.`,
    );
  if (result.status === "suspicions_unreadable")
    throw unreadableSuspicions(`whether ${documentPath} is suspect`);
  if (result.status === "document_missing")
    throw new CommandFailure(
      "freshness_document_missing",
      `${documentPath} cannot be read, so it cannot be confirmed.`,
    );
  write(
    { schemaVersion: 1, documentPath, ...result },
    `Confirmed ${documentPath} still holds (${result.documentHash.slice(0, 19)}).\n${CONFIRMED_PATHS_TEXT[result.confirmedPaths]}`,
  );
  return 0;
}
