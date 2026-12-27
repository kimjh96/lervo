// `lervo knowledge proposal list|apply|decline` (ADR-0687, delivery.md "Proposals for repository
// documents"): what an agent does with a proposal the commit gate or `Stop` offered. `apply` writes
// the three-way merge into the working tree for the agent to commit as its own separate commit, and
// keeps the frozen list true in the same change; `decline` records the reason.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeFrozenListEntries,
  sha256,
  withKnowledgeFrozenList,
  withKnowledgeFrozenListHash,
} from "@lervo/repository-knowledge";
import {
  agedDocumentProposals,
  declineDocumentProposal,
  DocumentProposalBaseUnresolved,
  inspectDocumentProposals,
  readDocumentProposalContent,
  type DocumentProposalDeclineReason,
  type TimedDocumentProposal,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { mergeThreeWays, workingBytes } from "./knowledge-proposal-git.js";
import { updateProposalGateState } from "./knowledge-proposal-state.js";
import { lookUpCommandSessionAgent } from "./session-agent.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

const REASONS: readonly DocumentProposalDeclineReason[] = [
  "out_of_scope",
  "incorrect",
  "superseded",
];
const PROPOSAL_ID = /^kpr_[a-f0-9]{24}$/u;

export const knowledgeProposalUsage =
  "  lervo knowledge proposal (list | apply <proposal-id> | decline <proposal-id> --reason <out_of_scope|incorrect|superseded>) [--root <path>] [--json]";

class ProposalCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type ProposalRequest =
  | { action: "list" }
  | { action: "apply"; id: string }
  | { action: "decline"; id: string; reasonCode: DocumentProposalDeclineReason };

const wrongLine = (message: string) =>
  new CommandUsageError(message, { code: "knowledge_proposal_usage" });

/** What the line asks for, read before the store opens (ADR-1032). */
function requestOf(
  [action, id, ...rest]: readonly string[],
  reason: string | undefined,
): ProposalRequest {
  if (action === "list" && id === undefined) return { action };
  if ((action !== "apply" && action !== "decline") || rest.length > 0)
    throw wrongLine("Use list, apply <id>, or decline <id> --reason <code>.");
  if (id === undefined || !PROPOSAL_ID.test(id))
    throw wrongLine("Name a proposal ID, such as kpr_0123456789abcdef01234567.");
  if (action === "apply") return { action, id };
  const reasonCode = REASONS.find((known) => known === reason);
  if (reasonCode === undefined) throw wrongLine(`--reason is one of ${REASONS.join(", ")}.`);
  return { action, id, reasonCode };
}

/** What a proposal command acts on: the store and the proposals it read from it. */
export interface ProposalCommandInput {
  storage: KnowledgeStoreStorage;
  evidenceRoot: string;
  executionRoot: string;
  proposals: Awaited<ReturnType<typeof inspectDocumentProposals>>["proposals"];
}

async function withProposals<T>(
  io: CliIo,
  root: string | undefined,
  action: (input: ProposalCommandInput) => Promise<T>,
): Promise<T> {
  const roots = await resolveCommandRoots(resolve(io.cwd, root ?? "."));
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const { proposals } = await inspectDocumentProposals(storage, roots.executionRoot);
    return await action({ storage, ...roots, proposals });
  } finally {
    await storage.close();
  }
}

function find<T extends TimedDocumentProposal>(proposals: readonly T[], id: string): T {
  const proposal = proposals.find((candidate) => candidate.proposalId === id);
  if (proposal === undefined)
    throw new ProposalCommandError(
      "knowledge_proposal_unknown",
      `The store holds no proposal ${id}; it may be applied or declined already.`,
    );
  return proposal;
}

/**
 * `.prettierignore` after `path` changed to `bytes` (`null`: deleted), or `null` when no block lists
 * it. A rewritten path keeps its line with the new bytes' hash (schema 2), so Prettier keeps
 * ignoring bytes Lervo reviewed and the committed bytes still match the proposal. Formatting here
 * would tie apply to each repository's Prettier version and configuration. A deleted path leaves
 * the list, because a listed path must exist. A line already gone counts as removed.
 */
function frozenListAfter(
  prettierignore: string,
  path: string,
  bytes: Buffer | null,
): string | null {
  const entries = knowledgeFrozenListEntries(prettierignore);
  if (entries === null || !entries.some((entry) => entry.path === path)) return null;
  return bytes === null
    ? withKnowledgeFrozenList(
        prettierignore,
        entries.filter((entry) => entry.path !== path),
      )
    : withKnowledgeFrozenListHash(prettierignore, path, sha256(bytes));
}

async function apply(input: ProposalCommandInput, id: string, now: Date) {
  const proposal = find(input.proposals, id);
  const base =
    proposal.baseHash === null
      ? null
      : Buffer.from(
          (await readDocumentProposalContent(input.storage, { contentHash: proposal.baseHash }))!,
        );
  const theirs = await readDocumentProposalContent(input.storage, proposal);
  const merge = await mergeThreeWays(
    base,
    await workingBytes(input.executionRoot, proposal.path),
    theirs === null ? null : Buffer.from(theirs),
  );
  if (merge.status === "conflict")
    throw new ProposalCommandError(
      "knowledge_proposal_conflict",
      `${proposal.path} conflicts with the proposal; apply it by hand, or decline it.`,
    );
  const target = resolve(input.executionRoot, proposal.path);
  if (merge.bytes === null) await rm(target, { force: true });
  else {
    // A layout move proposes a document at a path whose folder may not exist yet.
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, merge.bytes);
  }
  // The same change keeps the frozen list true: the new bytes' hash, or the line gone.
  const ignorePath = resolve(input.executionRoot, ".prettierignore");
  const ignore = await readFile(ignorePath, "utf8").catch(() => null);
  const frozen = ignore === null ? null : frozenListAfter(ignore, proposal.path, merge.bytes);
  if (frozen !== null) await writeFile(ignorePath, frozen);
  await updateProposalGateState(input.evidenceRoot, (state) => ({
    ...state,
    applications: [
      ...state.applications.filter((item) => item.itemId !== proposal.itemId),
      {
        itemId: proposal.itemId,
        itemContentHash: proposal.itemContentHash,
        path: proposal.path,
        appliedHash: merge.bytes === null ? null : sha256(merge.bytes),
        at: now.toISOString(),
      },
    ],
  }));
  return {
    proposalId: proposal.proposalId,
    path: proposal.path,
    frozenListUpdated: frozen !== null,
  };
}

/**
 * Declines the proposal `id` of the proposals `input` read. Only a decline that removed the item
 * is reported as one (pli_e5069900): one another writer changed or settled since that read throws.
 */
export async function declineProposal(
  input: ProposalCommandInput,
  decline: {
    id: string;
    reasonCode: DocumentProposalDeclineReason;
    sessionDigest: string;
    now: Date;
  },
) {
  const proposal = find(input.proposals, decline.id);
  const settlement = await declineDocumentProposal(input.storage, {
    proposal,
    sessionDigest: decline.sessionDigest,
    reasonCode: decline.reasonCode,
    now: decline.now,
  });
  if (settlement === "replaced")
    throw new ProposalCommandError(
      "knowledge_proposal_changed",
      `${proposal.proposalId} changed after it was read; nothing was declined. Run \`lervo knowledge proposal list\` and decline what it holds now.`,
    );
  if (settlement === "gone")
    throw new ProposalCommandError(
      "knowledge_proposal_settled",
      `${proposal.proposalId} was settled by another writer after it was read; nothing was declined.`,
    );
  return { proposalId: proposal.proposalId, path: proposal.path, declined: decline.reasonCode };
}

/** `lervo knowledge proposal list|apply <id>|decline <id> --reason <code>`. */
export async function runKnowledgeProposal(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: { root: { type: "string" }, json: { type: "boolean" }, reason: { type: "string" } },
    });
    const request = requestOf(positionals, values.reason);
    const result = await withProposals(io, values.root, async (input) => {
      if (request.action === "list") {
        const aged = new Set(
          agedDocumentProposals(input.proposals, now).map((item) => item.itemId),
        );
        return input.proposals.map((proposal) => ({
          proposalId: proposal.proposalId,
          path: proposal.path,
          kinds: proposal.kinds,
          storedAt: proposal.storedAt,
          pending: proposal.pending,
          aged: aged.has(proposal.itemId),
        }));
      }
      if (request.action === "apply") return apply(input, request.id, now);
      find(input.proposals, request.id);
      // The session that declines, from its launch record; never the environment alone.
      const session = await lookUpCommandSessionAgent(environment);
      if (session.status !== "agent")
        throw new ProposalCommandError(
          session.status === "unreadable"
            ? "launch_records_unreadable"
            : "knowledge_proposal_session_required",
          "Only an agent session declines a proposal; run it from the session it was offered to.",
        );
      return declineProposal(input, {
        id: request.id,
        reasonCode: request.reasonCode,
        sessionDigest: providerSessionDigest(
          session.session.provider,
          session.session.providerSessionId,
        ),
        now,
      });
    });
    if (json) io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    else if (Array.isArray(result))
      io.stdout(
        result.length === 0
          ? "No stored document proposals.\n"
          : `${result
              .map(
                (item) =>
                  `${item.proposalId} ${item.path} (${item.kinds.join(", ")}) stored ${item.storedAt}${item.pending ? "" : ", not pending here"}${item.aged ? ", aged" : ""}`,
              )
              .join("\n")}\n`,
      );
    else if ("declined" in result)
      io.stdout(`Declined ${result.proposalId} (${result.path}): ${result.declined}.\n`);
    else
      io.stdout(
        `Wrote ${result.path} from ${result.proposalId}${result.frozenListUpdated ? " and updated its frozen-list entry" : ""}. Commit it as its own commit; the next Lervo gate records it as applied.\n`,
      );
    return 0;
  } catch (error) {
    const code =
      error instanceof ProposalCommandError ||
      error instanceof DocumentProposalBaseUnresolved ||
      error instanceof CommandUsageError
        ? error.code
        : "knowledge_proposal_failed";
    const message = error instanceof Error ? error.message : String(error);
    if (json) io.stderr(`${JSON.stringify({ error: code, message })}\n`);
    else
      writeCommandError(io, error, {
        usage: knowledgeProposalUsage,
        fallbackCode: "knowledge_proposal_failed",
      });
    return 1;
  }
}
