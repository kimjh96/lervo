import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { validateSchema, type TerminalTurnDeclaredEventPayload } from "@lervo/schemas";
import {
  assessCanonicalization,
  parseCanonicalizationOutcome,
  type CanonicalizationOutcome,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { terminalUsage } from "./terminal-command-usage.js";
import {
  latestTerminalEventOfType,
  newTerminalIdentifier,
  terminalEventDraft,
} from "./terminal-event-coordinates.js";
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

type TerminalTurnDeclarationDraft = Pick<
  TerminalTurnDeclaredEventPayload,
  | "taskMode"
  | "canonicalizationDisposition"
  | "knowledgeDisposition"
  | "deliberationDisposition"
  | "deliberationId"
> & { canonicalizationOutcome: CanonicalizationOutcome | null };

/** The bound on finding where the turn began, for a declaration that cannot be assessed. */
const UNASSESSED_REASON_MS = 2_500;

const PENDING_USER_APPROVAL_REMOVED =
  "pending_user_approval was removed: no change waits for the owner. Write the canonical change yourself and declare canonical_sources_updated with a canonical_update outcome, or canonical_sources_current. Declare knowledgeDisposition current or refreshed, or pending_background when knowledge lifecycle work remains for Lervo's background reviewer. Git undoes any change.";

function parseTurnDeclarationDraft(value: string): TerminalTurnDeclarationDraft {
  if (Buffer.byteLength(value) > 16 * 1024)
    throw new Error("The terminal turn declaration exceeds 16 KiB.");
  const parsed = JSON.parse(value) as Record<string, unknown>;
  const allowed = new Set([
    "taskMode",
    "canonicalizationDisposition",
    "canonicalizationOutcome",
    "knowledgeDisposition",
    "deliberationDisposition",
    "deliberationId",
  ]);
  if (
    parsed === null ||
    Array.isArray(parsed) ||
    Object.keys(parsed).some((key) => !allowed.has(key))
  )
    throw new Error("The terminal turn declaration contains unsupported fields.");
  const taskModes = ["inquiry", "change", "review", "continuation", "approval_response"] as const;
  // ADR-0561: nothing waits for the owner, so a new declaration cannot claim
  // `pending_user_approval`. The value stays in the event schema only so stored declarations parse.
  if (
    parsed.canonicalizationDisposition === "pending_user_approval" ||
    parsed.knowledgeDisposition === "pending_user_approval"
  )
    throw new Error(PENDING_USER_APPROVAL_REMOVED);
  const canonicalization = [
    "not_applicable_read_only",
    "canonical_sources_current",
    "canonical_sources_updated",
  ] as const;
  const knowledge = [
    "not_applicable_read_only",
    "current",
    "refreshed",
    "pending_background",
  ] as const;
  const deliberation = ["not_requested", "completed", "no_consensus", "failed"] as const;
  if (!taskModes.includes(parsed.taskMode as (typeof taskModes)[number]))
    throw new Error("The terminal taskMode is invalid.");
  if (
    !canonicalization.includes(
      parsed.canonicalizationDisposition as (typeof canonicalization)[number],
    )
  )
    throw new Error("The canonicalizationDisposition is invalid.");
  const canonicalizationOutcome =
    parsed.canonicalizationOutcome === null
      ? null
      : parseCanonicalizationOutcome(parsed.canonicalizationOutcome);
  if (!knowledge.includes(parsed.knowledgeDisposition as (typeof knowledge)[number]))
    throw new Error("The knowledgeDisposition is invalid.");
  if (!deliberation.includes(parsed.deliberationDisposition as (typeof deliberation)[number]))
    throw new Error("The deliberationDisposition is invalid.");
  if (
    parsed.deliberationId !== null &&
    (typeof parsed.deliberationId !== "string" ||
      !/^dlb_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u.test(parsed.deliberationId))
  )
    throw new Error("The deliberationId is invalid.");
  return {
    ...(parsed as Omit<TerminalTurnDeclarationDraft, "canonicalizationOutcome">),
    canonicalizationOutcome,
  };
}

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
    throw new Error("An inquiry declaration cannot bind changed repository bytes.");
  if (
    repositoryChanged &&
    (draft.canonicalizationDisposition === "not_applicable_read_only" ||
      draft.knowledgeDisposition === "not_applicable_read_only")
  )
    throw new Error(
      "A repository-changing turn requires canonicalization and knowledge dispositions.",
    );
  if (
    !repositoryChanged &&
    (draft.canonicalizationDisposition !== "not_applicable_read_only" ||
      draft.knowledgeDisposition !== "not_applicable_read_only")
  )
    throw new Error(
      "An unchanged turn must use read-only canonicalization and knowledge dispositions.",
    );
  if (repositoryChanged && draft.canonicalizationOutcome === null)
    throw new Error("A repository-changing turn requires a canonicalizationOutcome.");
  if (!repositoryChanged && draft.canonicalizationOutcome !== null)
    throw new Error("An unchanged turn must use a null canonicalizationOutcome.");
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
  throw new Error(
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
    throw new Error("--provider must be codex or claude.");
  if (
    typeof values.observation !== "string" ||
    !/^tobs_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u.test(values.observation)
  )
    throw new Error("--observation is invalid.");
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
      throw new Error("The declaration must be supplied through --stdin.");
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
    if (context === undefined) throw new Error("No matching prepared terminal observation exists.");
    const contextRevision = context.payload.repositoryRevision;
    if (typeof contextRevision !== "string")
      throw new Error("The prepared terminal observation has no repository revision.");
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
        })
      : [];
    // ADR-0561: `pending_background` claims that lifecycle work remains for Lervo's background
    // reviewer, which applies it after its own cross-check; nothing waits for the owner.
    if (
      repositoryChanged &&
      draft.knowledgeDisposition !== "pending_background" &&
      knowledgeLifecycleIssues.length > 0
    ) {
      throw new Error(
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
      throw new Error("The terminal turn declaration does not satisfy the bounded contract.");
    if (!terminalDeliberationDeclarationMatches(storage.events, payload))
      throw new Error(
        "The declared deliberation result is not bound to a matching completed deliberation event.",
      );
    const providerSessionDigest = context.payload.providerSessionDigest;
    const providerTurnDigest = context.payload.providerTurnDigest;
    if (
      typeof providerSessionDigest !== "string" ||
      (providerTurnDigest !== null && typeof providerTurnDigest !== "string")
    )
      throw new Error("The prepared provider coordinates are invalid.");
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
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n${terminalUsage}\n`);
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
