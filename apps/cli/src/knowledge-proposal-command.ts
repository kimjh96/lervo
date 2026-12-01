// `lervo knowledge proposals` (ADR-0687, delivery.md "Proposals for repository documents"): the
// stored document proposals pending in this checkout, and the agent's two answers to an offer.
// `apply` writes the merged document into the working tree for the agent to commit; `decline`
// records a reason code. Neither stages nor commits anything.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  applyKnowledgeProposal,
  declineKnowledgeProposal,
  KnowledgeProposalError,
  listKnowledgeProposals,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const knowledgeProposalUsage =
  "  lervo knowledge proposals [apply <proposal-id> | decline <proposal-id> --reason <out_of_scope|incorrect|superseded>] [--session <provider-session-id>] [--root <path>] [--json]";

const REASONS = ["out_of_scope", "incorrect", "superseded"] as const;

class KnowledgeProposalUsageError extends Error {}

function json(value: unknown): string {
  return `${JSON.stringify({ schemaVersion: 1, ...(value as object) }, null, 2)}\n`;
}

export async function runKnowledgeProposals(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): Promise<number> {
  const asJson = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        reason: { type: "string" },
        session: { type: "string" },
      },
    });
    const [action, proposalId, ...rest] = positionals;
    if (rest.length > 0 || (action !== undefined && proposalId === undefined))
      throw new KnowledgeProposalUsageError("Name one proposal ID, such as kpr_….");
    // The session the agent runs in; Claude Code names it, another provider passes --session.
    const session = values.session ?? environment.CLAUDE_CODE_SESSION_ID;
    const sessionDigest = session === undefined || session === "" ? null : sha256(session);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
    const root = roots.executionRoot;
    try {
      if (action === undefined) {
        const proposals = await listKnowledgeProposals({ storage, root });
        io.stdout(
          asJson
            ? json({ proposals })
            : proposals.length === 0
              ? "No stored document proposal is pending in this checkout.\n"
              : `${proposals
                  .map(
                    (line) =>
                      `${line.proposalId}  ${line.path}  ${line.kinds.join(",")}  ${line.merge}${line.frozenListRemovals.length > 0 ? "  frozen-list line" : ""}`,
                  )
                  .join("\n")}\n`,
        );
        return 0;
      }
      if (action === "apply") {
        const applied = await applyKnowledgeProposal({
          storage,
          root,
          proposalId: proposalId!,
          sessionDigest,
          now: now(),
        });
        io.stdout(
          asJson
            ? json(applied)
            : applied.status === "applied"
              ? `Applied the proposal to ${applied.path}${applied.frozenListRemovals.length > 0 ? " and deleted its .prettierignore frozen-list line" : ""}. Review it and commit it as its own commit; Lervo records it applied with that commit.\n`
              : applied.status === "conflict"
                ? `The proposal for ${applied.path} conflicts with this checkout's change; nothing was written. Merge it by hand, or decline it.\n`
                : `The proposal for ${applied.path} is not pending here: this checkout's committed bytes are not its base. Nothing was written.\n`,
        );
        return applied.status === "applied" ? 0 : 1;
      }
      if (action === "decline") {
        const reason = REASONS.find((code) => code === values.reason);
        if (reason === undefined)
          throw new KnowledgeProposalUsageError(
            "`decline` needs --reason out_of_scope, incorrect, or superseded.",
          );
        const declined = await declineKnowledgeProposal({
          storage,
          root,
          proposalId: proposalId!,
          reasonCode: reason,
          sessionDigest,
          now: now(),
        });
        io.stdout(
          asJson
            ? json({ ...declined, reasonCode: reason })
            : `Declined the proposal for ${declined.path} (${reason})${declined.removed ? "; the store no longer holds it" : reason === "out_of_scope" ? "; the next pull request that touches it is offered it again" : ""}.\n`,
        );
        return 0;
      }
      throw new KnowledgeProposalUsageError(`Unknown proposals action ${action}.`);
    } finally {
      await storage.close();
    }
  } catch (error) {
    if (error instanceof KnowledgeProposalUsageError || error instanceof TypeError) {
      io.stderr(`${error.message}\n${knowledgeProposalUsage}\n`);
      return 1;
    }
    if (error instanceof KnowledgeProposalError && !asJson) {
      io.stderr(`${error.code}: ${error.message}\n`);
      return 1;
    }
    writeCommandError(io, error, { json: asJson });
    return 1;
  }
}
