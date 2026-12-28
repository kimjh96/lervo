import type { TerminalTurnDeclaredEventPayload } from "@lervo/schemas";
import {
  parseCanonicalizationOutcome,
  type CanonicalizationOutcome,
} from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";

/** What an agent declares about its turn, before it is bound to the turn's own bytes. */
export type TerminalTurnDeclarationDraft = Pick<
  TerminalTurnDeclaredEventPayload,
  | "taskMode"
  | "canonicalizationDisposition"
  | "knowledgeDisposition"
  | "deliberationDisposition"
  | "deliberationId"
> & { canonicalizationOutcome: CanonicalizationOutcome | null };

const PENDING_USER_APPROVAL_REMOVED =
  "pending_user_approval was removed: no change waits for the owner. Write the canonical change yourself and declare canonical_sources_updated with a canonical_update outcome, or canonical_sources_current. Declare knowledgeDisposition current or refreshed, or pending_background when knowledge lifecycle work remains for Lervo's background reviewer. Git undoes any change.";

/** Reads a declaration, or refuses it with `terminal_declaration_invalid` and the field at fault. */
export function parseTurnDeclarationDraft(value: string): TerminalTurnDeclarationDraft {
  if (Buffer.byteLength(value) > 16 * 1024)
    throw new CommandFailure(
      "terminal_declaration_invalid",
      "The terminal turn declaration exceeds 16 KiB.",
    );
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
    throw new CommandFailure(
      "terminal_declaration_invalid",
      "The terminal turn declaration contains unsupported fields.",
    );
  const taskModes = ["inquiry", "change", "review", "continuation", "approval_response"] as const;
  // ADR-0561: nothing waits for the owner, so a new declaration cannot claim
  // `pending_user_approval`. The value stays in the event schema only so stored declarations parse.
  if (
    parsed.canonicalizationDisposition === "pending_user_approval" ||
    parsed.knowledgeDisposition === "pending_user_approval"
  )
    throw new CommandFailure("terminal_declaration_invalid", PENDING_USER_APPROVAL_REMOVED);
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
    throw new CommandFailure("terminal_declaration_invalid", "The terminal taskMode is invalid.");
  if (
    !canonicalization.includes(
      parsed.canonicalizationDisposition as (typeof canonicalization)[number],
    )
  )
    throw new CommandFailure(
      "terminal_declaration_invalid",
      "The canonicalizationDisposition is invalid.",
    );
  const canonicalizationOutcome =
    parsed.canonicalizationOutcome === null
      ? null
      : parseCanonicalizationOutcome(parsed.canonicalizationOutcome);
  if (!knowledge.includes(parsed.knowledgeDisposition as (typeof knowledge)[number]))
    throw new CommandFailure(
      "terminal_declaration_invalid",
      "The knowledgeDisposition is invalid.",
    );
  if (!deliberation.includes(parsed.deliberationDisposition as (typeof deliberation)[number]))
    throw new CommandFailure(
      "terminal_declaration_invalid",
      "The deliberationDisposition is invalid.",
    );
  if (
    parsed.deliberationId !== null &&
    (typeof parsed.deliberationId !== "string" ||
      !/^dlb_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u.test(parsed.deliberationId))
  )
    throw new CommandFailure("terminal_declaration_invalid", "The deliberationId is invalid.");
  return {
    ...(parsed as Omit<TerminalTurnDeclarationDraft, "canonicalizationOutcome">),
    canonicalizationOutcome,
  };
}
