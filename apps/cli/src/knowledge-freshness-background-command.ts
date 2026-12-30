// `lervo knowledge freshness suspects|confirm --background` (ADR-1137): what the resident asks about
// living documents from the knowledge store view, and an agent's answer to it.
import { messageText } from "@lervo/message-catalog";
import {
  confirmBackgroundFreshnessQuestions,
  documentFreshnessPolicy,
  documentFreshnessReasonAsks,
  documentFreshnessReasonText,
  isBackgroundFreshnessQuestionId,
  listBackgroundFreshnessQuestions,
  loadRepositoryKnowledgePolicy,
  sha256,
  type BackgroundFreshnessConfirmation,
  type BackgroundFreshnessQuestion,
  type ListedBackgroundFreshnessQuestion,
} from "@lervo/repository-knowledge";
import { knowledgeStoreViewInspection } from "@lervo/repository-knowledge-runtime";

import { CommandFailure, CommandUsageError } from "./command-error-output.js";
import { knowledgeCommandIdentity } from "./knowledge-session-identity.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** The reasons that ask for something, each once. */
function reasonTexts({ reasons }: Pick<BackgroundFreshnessQuestion, "reasons">): string[] {
  const subject = messageText("freshness.background.subject");
  return [
    ...new Set(
      reasons
        .filter((reason) => documentFreshnessReasonAsks(reason.reason))
        .map(
          (reason) =>
            `${reason.line > 0 ? `:${reason.line} ` : ""}${documentFreshnessReasonText(reason, subject)}`,
        ),
    ),
  ];
}

/** A question as its ID and document, with every reason and what to know of it on lines below. */
function questionText(question: ListedBackgroundFreshnessQuestion): string {
  const { questionId, documentPath, differs } = question;
  const notes = [
    ...(questionId === null ? [messageText("freshness.background.unreadableDocument")] : []),
    ...(differs === null
      ? [messageText("freshness.background.differsUnknown")]
      : differs.length > 0
        ? [messageText("freshness.background.differs", { paths: differs.join(", ") })]
        : []),
  ];
  return [
    `${questionId ?? "-"}  ${documentPath}`,
    ...[...reasonTexts(question), ...notes].map((line) => `    ${line}`),
  ].join("\n");
}

function answerText(answer: BackgroundFreshnessConfirmation): string {
  if (answer.status === "not_asked")
    return messageText("freshness.background.notAsked", { question: answer.questionId });
  if (answer.status === "not_kept")
    return messageText("freshness.background.notKept", { path: answer.documentPath });
  const { documentPath: path, stillAsked } = answer;
  return [
    messageText("freshness.background.confirmed", {
      path,
      reasons: reasonTexts(answer).join("; "),
    }),
    ...(stillAsked > 0
      ? [messageText("freshness.background.stillAsked", { path, count: stillAsked })]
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
  if (
    action === "confirm" &&
    (positionals.length === 0 || !positionals.every(isBackgroundFreshnessQuestionId))
  )
    throw new CommandUsageError(messageText("freshness.background.idRequired"));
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
    const questions = await listBackgroundFreshnessQuestions({
      ...{ viewRoot, recordRoots, root: executionRoot, now },
    });
    if (questions === null) throw unreadable();
    const lines =
      questions.length === 0
        ? [messageText("freshness.background.none")]
        : [
            messageText("freshness.background.place", { root: viewRoot }),
            ...questions.map(questionText),
          ];
    write({ schemaVersion: 1, readAt: viewRoot, questions }, `${lines.join("\n")}\n`);
    return 0;
  }
  const identity = await knowledgeCommandIdentity(environment);
  const answers = await confirmBackgroundFreshnessQuestions({
    ...{ viewRoot, recordRoots, root: executionRoot, stateRoot: evidenceRoot, now },
    questionIds: positionals,
    sessionDigest: identity.status === "agent" ? sha256(identity.providerSessionId) : null,
  });
  if (answers === null) throw unreadable();
  write({ schemaVersion: 1, answers }, `${answers.map(answerText).join("\n")}\n`);
  return answers.every(({ status }) => status === "confirmed") ? 0 : 1;
}
