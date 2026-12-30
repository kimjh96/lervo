// `lervo knowledge freshness suspects|confirm --background` (ADR-1137): what the resident asks about
// living documents from the knowledge store view, and an agent's answer to it.
import { relative, resolve } from "node:path";

import { messageText } from "@lervo/message-catalog";
import {
  confirmBackgroundFreshnessQuestions,
  documentFreshnessPolicy,
  documentFreshnessReasonAsks,
  documentFreshnessReasonText,
  listBackgroundFreshnessQuestions,
  loadRepositoryKnowledgePolicy,
  sha256,
  type BackgroundFreshnessConfirmation,
  type BackgroundFreshnessQuestion,
} from "@lervo/repository-knowledge";
import { knowledgeStoreViewInspection } from "@lervo/repository-knowledge-runtime";

import { CommandFailure, CommandUsageError } from "./command-error-output.js";
import { knowledgeCommandIdentity } from "./knowledge-session-identity.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/**
 * A document's line names this many of the reasons that ask for something and counts the rest of
 * them; JSON holds every reason.
 */
const MAXIMUM_REASONS_SHOWN = 8;

function reasonsText({ reasons }: Pick<BackgroundFreshnessQuestion, "reasons">): string {
  const subject = messageText("freshness.background.subject");
  const texts = [
    ...new Set(
      reasons
        .filter((reason) => documentFreshnessReasonAsks(reason.reason))
        .map(
          (reason) =>
            `${reason.line > 0 ? `:${reason.line} ` : ""}${documentFreshnessReasonText(reason, subject)}`,
        ),
    ),
  ];
  const more = texts.length - MAXIMUM_REASONS_SHOWN;
  return [
    ...texts.slice(0, MAXIMUM_REASONS_SHOWN),
    ...(more > 0 ? [messageText("freshness.background.more", { count: more })] : []),
  ].join("; ");
}

function answerText(answer: BackgroundFreshnessConfirmation): string {
  const { documentPath: path } = answer;
  if (answer.status === "not_asked") return messageText("freshness.background.notAsked", { path });
  if (answer.status === "document_missing")
    return messageText("freshness.background.missing", { path });
  if (answer.status === "document_unreadable")
    return messageText("freshness.background.unreadableDocument", { path });
  return [
    messageText("freshness.background.confirmed", { path, reasons: reasonsText(answer) }),
    ...(answer.confirmedPaths === "unreadable"
      ? [messageText("freshness.background.pathsUnreadable", { path })]
      : []),
    ...(answer.stillAsked > 0
      ? [messageText("freshness.background.stillAsked", { path, count: answer.stillAsked })]
      : []),
  ].join("\n");
}

function unreadable(): CommandFailure {
  return new CommandFailure(
    "freshness_suspicions_unreadable",
    messageText("freshness.background.unreadable"),
  );
}

export async function runFreshnessBackgroundAction(
  action: "suspects" | "confirm",
  positionals: readonly string[],
  root: string,
  now: Date,
  write: (value: unknown, text: string) => void,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (action === "suspects" && positionals.length > 0)
    throw new CommandUsageError(messageText("freshness.background.takesNoPath"));
  if (action === "confirm" && positionals.length === 0)
    throw new CommandUsageError(messageText("freshness.background.pathRequired"));
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(root);
  const { checkoutRoot, stateRoot: viewRoot } = await knowledgeStoreViewInspection(executionRoot);
  if (viewRoot === checkoutRoot)
    throw new CommandFailure(
      "freshness_no_background_view",
      messageText("freshness.background.noView"),
    );
  const policy = await loadRepositoryKnowledgePolicy(executionRoot);
  const { recordRoots } = documentFreshnessPolicy(policy);
  if (action === "suspects") {
    const questions = await listBackgroundFreshnessQuestions({ viewRoot, recordRoots, now });
    if (questions === null) throw unreadable();
    const lines = questions.map(
      (question) => `${question.documentPath}  ${reasonsText(question)}\n`,
    );
    write(
      { schemaVersion: 1, questions },
      lines.length === 0 ? `${messageText("freshness.background.none")}\n` : lines.join(""),
    );
    return 0;
  }
  const identity = await knowledgeCommandIdentity(environment);
  const answers = await confirmBackgroundFreshnessQuestions({
    ...{ viewRoot, recordRoots, root: executionRoot, stateRoot: evidenceRoot, now },
    documentPaths: positionals.map((path) =>
      relative(executionRoot, resolve(root, path)).split("\\").join("/"),
    ),
    sessionDigest: identity.status === "agent" ? sha256(identity.providerSessionId) : null,
  });
  if (answers === null) throw unreadable();
  write({ schemaVersion: 1, answers }, `${answers.map(answerText).join("\n")}\n`);
  return answers.every(({ status }) => status === "confirmed") ? 0 : 1;
}
