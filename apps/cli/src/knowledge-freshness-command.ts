import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import { messageText } from "@lervo/message-catalog";
import {
  documentFreshnessPolicy,
  loadRepositoryKnowledgePolicy,
} from "@lervo/repository-knowledge";
import {
  requestKnowledgeResidentCycle,
  acknowledgeFreshnessCandidate,
  assertFreshnessEventsWritable,
  DocumentFreshnessOperationError,
  inspectDocumentFreshnessStatus,
  knowledgeStoreViewInspection,
  knowledgeStoreViewInspectionStorage,
  listDocumentFreshnessReview,
  renderDocumentFreshnessDiff,
  requireFreshnessCandidate,
  revertFreshnessCandidate,
  withDocumentFreshnessOwnerLock,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { runFreshnessBackgroundAction } from "./knowledge-freshness-background-command.js";
import { runFreshnessSuspicionAction } from "./knowledge-freshness-suspicion-command.js";
import {
  formatDocumentFreshnessCandidate,
  formatDocumentFreshnessReview,
  formatDocumentFreshnessStatus,
} from "./knowledge-freshness-format.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import type { CliIo } from "./types.js";

const actions = ["status", "review", "revert", "acknowledge", "suspects", "confirm"] as const;
type Action = (typeof actions)[number];

/**
 * `lervo knowledge freshness status|review|revert|acknowledge` (ADR-0463). Lervo applies every
 * cross-checked change itself (ADR-0561), so the owner inspects and undoes; nothing asks to approve.
 * `suspects` and `confirm` (ADR-0716) list and settle the living documents a change made suspect;
 * with `--background` (ADR-1137), those the resident asks about.
 */
export async function runKnowledgeFreshness(args: string[], io: CliIo): Promise<number> {
  let json = false;
  try {
    const action = args[0] as Action | undefined;
    json = args.includes("--json");
    if (args[0] === "apply" || args[0] === "reject")
      throw new CommandUsageError(
        `Freshness ${args[0]} was removed: Lervo applies cross-checked changes itself and reports each one; undo one with lervo knowledge freshness revert <candidate-id>.`,
      );
    if (action === undefined || !actions.includes(action))
      throw new CommandUsageError(`Document freshness requires ${actions.join(", ")}.`);
    const parsed = parseArgs({
      args: args.slice(1),
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        background: { type: "boolean" },
      },
    });
    json = parsed.values.json === true;
    const background = parsed.values.background === true;
    if (background && action !== "suspects" && action !== "confirm")
      throw new CommandUsageError(messageText("freshness.background.notFor", { action }));
    const root = resolve(io.cwd, parsed.values.root ?? ".");
    const now = new Date();
    const write = (value: unknown, text: string) =>
      io.stdout(json ? `${JSON.stringify(value, null, 2)}\n` : text);
    if (action === "status") {
      if (parsed.positionals.length > 0)
        throw new CommandUsageError("Freshness status takes no candidate ID.");
      const status = await inspectDocumentFreshnessStatus(root, now);
      write(status, formatDocumentFreshnessStatus(status));
      return 0;
    }
    if (action === "suspects" || action === "confirm") {
      const run = background ? runFreshnessBackgroundAction : runFreshnessSuspicionAction;
      return await run(action, parsed.positionals, root, now, write);
    }
    if (action === "review" && parsed.positionals.length === 0) {
      const candidates = await listDocumentFreshnessReview(root, now);
      write({ schemaVersion: 1, candidates }, formatDocumentFreshnessReview(candidates));
      return 0;
    }
    if (parsed.positionals.length !== 1)
      throw new CommandUsageError(`Freshness ${action} requires exactly one candidate ID.`);
    const candidateId = parsed.positionals[0]!;
    // Candidates live where the stage ran: the view under store authority, else the checkout. A
    // linked worktree has no view; its main checkout's is locked and woken, as the stage there is.
    const storage = await openProjectStorage(
      (await knowledgeStoreViewInspection(root)).checkoutRoot,
    );
    try {
      const repositoryRoot = storage.paths.repositoryRoot;
      const state = await knowledgeStoreViewInspectionStorage(storage);
      const stateRoot = state.paths.repositoryRoot;
      if (action === "review") {
        const candidate = await requireFreshnessCandidate(stateRoot, candidateId);
        const diff = await renderDocumentFreshnessDiff(state, candidate);
        write(
          { schemaVersion: 1, candidate, diff },
          formatDocumentFreshnessCandidate(candidate, diff),
        );
        return 0;
      }
      if (action === "revert" && stateRoot !== repositoryRoot)
        throw new DocumentFreshnessOperationError(
          "candidate_not_reviewable",
          `Under store authority, candidate ${candidateId} reaches the repository as a knowledge proposal; undo it with lervo knowledge proposal decline <proposal-id> --reason incorrect.`,
        );
      assertFreshnessEventsWritable(storage);
      const policy = documentFreshnessPolicy(await loadRepositoryKnowledgePolicy(repositoryRoot));
      const result = await withDocumentFreshnessOwnerLock(repositoryRoot, async () => {
        const candidate = await requireFreshnessCandidate(stateRoot, candidateId);
        return action === "revert"
          ? revertFreshnessCandidate({
              storage,
              candidate,
              revertedBy: "owner",
              holdDays: policy.holdDays,
              now,
            })
          : acknowledgeFreshnessCandidate(stateRoot, candidate, now);
      });
      // ADR-0606: the decision changes freshness state no event records.
      await requestKnowledgeResidentCycle(repositoryRoot);
      write(
        { schemaVersion: 1, candidate: result },
        `Freshness candidate ${result.candidateId}: ${result.state}\n`,
      );
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    writeCommandError(io, error, { json, usage: knowledgeUsage });
    return 1;
  }
}
