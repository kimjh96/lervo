import type { ConversationResponder } from "@lervo/interaction";
import type { ConversationInboundEvent, WritingContract } from "@lervo/schemas";
import type { ArtifactStore } from "@lervo/storage-contract";
import type { ConversationDeliberationSummary } from "@lervo/conversation-deliberation-contract";

export type {
  ConversationDeliberationStatus,
  ConversationDeliberationSummary,
} from "@lervo/conversation-deliberation-contract";

/** ADR-0694 removed `/lervo command` and `/lervo approval`, which read Hub commands. */
export type ParsedConversationControlCommand =
  | { operation: "deliberation_start"; policyId: string; topic: string }
  | { operation: "deliberation_resume"; deliberationId: string }
  | { operation: "deliberation_status"; deliberationId: string };

export interface ConversationDeliberationPort {
  start(input: {
    event: ConversationInboundEvent;
    policyId: string;
    topic: string;
    requestedAt: string;
  }): Promise<ConversationDeliberationSummary>;
  resume(input: {
    event: ConversationInboundEvent;
    deliberationId: string;
    requestedAt: string;
  }): Promise<ConversationDeliberationSummary>;
  inspect(input: {
    event: ConversationInboundEvent;
    deliberationId: string;
    inspectedAt: string;
  }): Promise<ConversationDeliberationSummary>;
}

export interface ConversationDeliberationResponderOptions {
  artifactStore: ArtifactStore;
  deliberations: ConversationDeliberationPort;
  writingContract: WritingContract;
  now?: () => Date;
}

export type ConversationControlResponderPort = ConversationResponder;

export class ConversationControlError extends Error {
  constructor(
    readonly code:
      | "control_access_denied"
      | "control_command_invalid"
      | "deliberation_source_failed"
      | "message_artifact_invalid"
      | "writing_publication_blocked",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ConversationControlError";
  }
}
