import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { validateSchema, type TerminalTurnDeclaredEventPayload } from "@lervo/schemas";
import {
  assessCanonicalization,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  parseTurnDeclarationDraft,
  type TerminalTurnDeclarationDraft,
} from "./terminal-declaration-draft.js";
import { terminalUsage } from "./terminal-command-usage.js";
import {
  latestTerminalEventOfType,
  newTerminalIdentifier,
  terminalEventDraft,
} from "./terminal-event-coordinates.js";
import { unstoredPreparationCacheLine } from "./knowledge-query-output.js";
import { inspectTerminalRepositoryKnowledgeLifecycle } from "./terminal-knowledge-lifecycle-inspection.js";
import {
  readPreparedRepositorySnapshot,
  type PreparedRepositorySnapshot,
} from "./terminal-prepared-snapshot.js";
import { foundCheckouts } from "./terminal-freshness-turn-change.js";
import { freshnessOpenAtDeclaration } from "./terminal-freshness-turn-end.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { turnAuthoredFiles } from "./terminal-turn-authored-files.js";
import { terminalDeliberationDeclarationMatches } from "./terminal-turn-observation.js";
import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import { foregroundKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import type { CliIo } from "./types.js";

/** The bound on finding where the turn began, for a declaration that cannot be assessed. */
const UNASSESSED_REASON_MS = 2_500;

/**
 * The checkout's files as this turn wrote them (pli_9a96e2a5): bytes a branch switch or a merge
 * of older work brought in keep their prepared hashes, so a declaration binds only the turn's own.
 */
function declaredFiles(
  root: string,
  prepared: PreparedRepositorySnapshot,
  files: Readonly<Record<string, string>>,
  context: { occurredAt: string },
) {
  return turnAuthoredFiles({
    root,
    preparedHead: Object.values(prepared.commits ?? {})[0] ?? null,
    turnStartedAt: new Date(context.occurredAt),
    beforeFiles: prepared.files,
    afterFiles: files,
  });
}

/** A declaration's dispositions must match whether the turn changed the repository's bytes. */
function assertDeclarationMatchesChange(
  draft: TerminalTurnDeclarationDraft,
  repositoryChanged: boolean,
): void {
  if (repositoryChanged && draft.taskMode === "inquiry")
    throw new CommandFailure(
      "terminal_declaration_mismatch",
      "An inquiry declaration cannot bind changed repository bytes.",
    );
  if (
    repositoryChanged &&
    (draft.canonicalizationDisposition === "not_applicable_read_only" ||
      draft.knowledgeDisposition === "not_applicable_read_only")
  )
    throw new CommandFailure(
      "terminal_declaration_mismatch",
      "A repository-changing turn requires canonicalization and knowledge dispositions.",
    );
  if (
    !repositoryChanged &&
    (draft.canonicalizationDisposition !== "not_applicable_read_only" ||
      draft.knowledgeDisposition !== "not_applicable_read_only")
  )
    throw new CommandFailure(
      "terminal_declaration_mismatch",
      "An unchanged turn must use read-only canonicalization and knowledge dispositions.",
    );
  if (repositoryChanged && draft.canonicalizationOutcome === null)
    throw new CommandFailure(
      "terminal_declaration_mismatch",
      "A repository-changing turn requires a canonicalizationOutcome.",
    );
  if (!repositoryChanged && draft.canonicalizationOutcome !== null)
    throw new CommandFailure(
      "terminal_declaration_mismatch",
      "An unchanged turn must use a null canonicalizationOutcome.",
    );
}

/**
 * ADR-0716: canonical sources are not current while the turn's change leaves living documents
 * suspect. A check that cannot run here leaves the claim to the turn end; its notice comes back, so
 * the declaration never reads as checked.
 */
async function refuseCurrentSourcesWithOpenDocuments(
  root: string,
  draft: TerminalTurnDeclarationDraft,
  repositoryChanged: boolean,
  context: NonNullable<ReturnType<typeof latestTerminalEventOfType>>,
): Promise<string | null> {
  if (!repositoryChanged || draft.canonicalizationDisposition !== "canonical_sources_current")
    return null;
  const open = await freshnessOpenAtDeclaration({
    workingDirectory: root,
    terminalSessionDigest: String(context.payload.providerSessionDigest),
    observationId: String(context.payload.observationId),
    turnStartedAt: new Date(context.occurredAt),
    now: new Date(),
  });
  if (open.documents.length === 0) return open.unchecked;
  const listed = open.documents.slice(0, 8).join(", ");
  throw new CommandFailure(
    "canonical_sources_open",
    `canonical_sources_current is refused: this turn leaves ${open.documents.length} living document${open.documents.length === 1 ? "" : "s"} suspect (${listed}${open.documents.length > 8 ? ", ..." : ""}). Update them, or confirm each with lervo knowledge freshness confirm <path>.${open.unchecked === null ? "" : `\n${open.unchecked}`}`,
  );
}

/** The command's own arguments, refused when they name no supported provider or prepared turn. */
function declarationOptions(args: string[]): {
  provider: TerminalIntegrationProvider;
  observation: string;
  stdin: boolean;
  root: string | undefined;
  json: boolean;
} {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      provider: { type: "string" },
      observation: { type: "string" },
      stdin: { type: "boolean" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
  if (values.provider !== "codex" && values.provider !== "claude")
    throw new CommandUsageError("--provider must be codex or claude.");
  if (
    typeof values.observation !== "string" ||
    !/^tobs_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u.test(values.observation)
  )
    throw new CommandUsageError("--observation is invalid.");
  return {
    provider: values.provider,
    observation: values.observation,
    stdin: values.stdin === true,
    root: values.root,
    json: values.json === true,
  };
}

export async function runTerminalDeclareCommand(args: string[], io: CliIo): Promise<number> {
  let storage: ProjectStorage | undefined;
  try {
    const options = declarationOptions(args);
    if (!options.stdin || io.stdin === undefined)
      throw new CommandUsageError("The declaration must be supplied through --stdin.");
    const draft = parseTurnDeclarationDraft(await io.stdin());
    // The declaration binds the checkout's bytes and records into the repository's store, where a
    // linked worktree's prepared turn lives.
    const roots = await resolveTerminalRoots(resolve(io.cwd, options.root ?? "."));
    const root = roots.executionRoot;
    storage = await openProjectStorage(roots.evidenceRoot);
    const context = latestTerminalEventOfType(
      storage.events,
      "terminal.context.prepared",
      (event) =>
        event.actor.kind === "provider" &&
        event.actor.provider === options.provider &&
        event.payload.observationId === options.observation,
    );
    if (context === undefined)
      throw new CommandFailure(
        "terminal_observation_absent",
        "No matching prepared terminal observation exists.",
      );
    const contextRevision = context.payload.repositoryRevision;
    if (typeof contextRevision !== "string")
      throw new CommandFailure(
        "terminal_observation_invalid",
        "The prepared terminal observation has no repository revision.",
      );
    const repository = await captureTerminalRepositorySnapshot(root);
    const repositoryChanged = contextRevision !== repository.revision;
    assertDeclarationMatchesChange(draft, repositoryChanged);
    const unchecked = await refuseCurrentSourcesWithOpenDocuments(
      root,
      draft,
      repositoryChanged,
      context,
    );
    const preparedSnapshot = await readPreparedRepositorySnapshot(root, options.observation);
    const unassessed =
      repositoryChanged && preparedSnapshot === null
        ? await unassessedReason(root, options.observation)
        : null;
    const supplementalSources = repositoryChanged ? await collectLocalKnowledgeSources(root) : [];
    const canonicalizationAssessment =
      repositoryChanged && preparedSnapshot !== null
        ? await assessCanonicalization({
            repositoryRoot: root,
            beforeRevision: preparedSnapshot.revision,
            afterRevision: repository.revision,
            beforeFiles: preparedSnapshot.files,
            afterFiles: await declaredFiles(root, preparedSnapshot, repository.files, context),
            disposition:
              draft.canonicalizationDisposition === "not_applicable_read_only"
                ? "canonical_sources_current"
                : draft.canonicalizationDisposition,
            ...(draft.canonicalizationOutcome === null
              ? {}
              : { outcome: draft.canonicalizationOutcome }),
            now: new Date(),
          })
        : null;
    const knowledgeLifecycleIssues = repositoryChanged
      ? await inspectTerminalRepositoryKnowledgeLifecycle({
          root,
          repositoryRevision: repository.revision,
          supplementalSources,
          materialization: foregroundKnowledgeMaterializationSettlement({
            repositoryRoot: root,
            io,
          }),
          keepReadings: (unstored) => {
            for (const cache of unstored)
              io.stderr(`${unstoredPreparationCacheLine(cache, "declaration")}\n`);
          },
        })
      : [];
    // ADR-0561: `pending_background` claims that lifecycle work remains for Lervo's background
    // reviewer, which applies it after its own cross-check; nothing waits for the owner.
    if (
      repositoryChanged &&
      draft.knowledgeDisposition !== "pending_background" &&
      knowledgeLifecycleIssues.length > 0
    ) {
      throw new CommandFailure(
        "knowledge_lifecycle_open",
        `The declared knowledge disposition is not supported by the current repository lifecycle: ${knowledgeLifecycleIssues
          .map((issue) => issue.code)
          .join(", ")}.`,
      );
    }
    const occurredAt = new Date().toISOString();
    const { canonicalizationOutcome: _canonicalizationOutcome, ...eventDraft } = draft;
    const payload: TerminalTurnDeclaredEventPayload = {
      declarationId: newTerminalIdentifier("tdecl"),
      contextEventId: context.eventId,
      repositoryRevision: repository.revision,
      ...eventDraft,
      declaredAt: occurredAt,
    };
    const validation = validateSchema("terminalTurnDeclaredEventPayload", payload);
    if (!validation.valid)
      throw new CommandFailure(
        "terminal_declaration_invalid",
        "The terminal turn declaration does not satisfy the bounded contract.",
      );
    if (!terminalDeliberationDeclarationMatches(storage.events, payload))
      throw new CommandFailure(
        "terminal_declaration_mismatch",
        "The declared deliberation result is not bound to a matching completed deliberation event.",
      );
    const providerSessionDigest = context.payload.providerSessionDigest;
    const providerTurnDigest = context.payload.providerTurnDigest;
    if (
      typeof providerSessionDigest !== "string" ||
      (providerTurnDigest !== null && typeof providerTurnDigest !== "string")
    )
      throw new CommandFailure(
        "terminal_observation_invalid",
        "The prepared provider coordinates are invalid.",
      );
    const terminalDraft = terminalEventDraft({
      projectId: storage.manifest.projectId,
      coordinates: {
        runId: context.runId,
        sessionId: context.sessionId,
        providerSessionDigest,
        providerTurnDigest,
      },
      provider: options.provider,
      actorKind: "agent",
      type: "terminal.turn.declared",
      occurredAt,
      payload,
    });
    const recorded = storage.events.append(terminalDraft);
    if (unchecked !== null) io.stderr(`${unchecked}\n`);
    io.stdout(
      options.json
        ? `${JSON.stringify({ schemaVersion: 1, status: "declared", eventId: recorded.event.eventId, canonicalizationAssessment, ...(unassessed === null ? {} : { canonicalizationUnassessed: unassessed }), knowledgeLifecycleIssues, ...payload }, null, 2)}\n`
        : `Terminal turn disposition declared.\nobservation: ${options.observation}\nrepositoryRevision: ${repository.revision}\ncanonicalization: ${canonicalizationAssessment?.status ?? (unassessed === null ? "not_applicable" : `not_assessed (${unassessed})`)}\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { usage: terminalUsage });
    return 1;
  } finally {
    await storage?.close();
  }
}

/**
 * Why a changed checkout's canonicalization is not assessed: it holds no snapshot of how the turn
 * found it, because the turn began in another checkout or the snapshot is gone.
 */
async function unassessedReason(root: string, observationId: string): Promise<string> {
  const found = await foundCheckouts(root, observationId, performance.now() + UNASSESSED_REASON_MS);
  if (typeof found === "string") return `no snapshot of the turn's start: ${found}`;
  const began = found.find((checkout) => checkout.prepared !== null);
  return began === undefined
    ? "no snapshot of the turn's start"
    : `the turn began in ${began.root}`;
}
