import { RepositoryKnowledgeError } from "./types.js";

/**
 * ADR-0952: the contract refused the provider's answer for one document. The message says what the
 * answer got wrong. The document and its exact bytes are named, so the caller can count the refusal
 * against that document and go on with the others.
 */
export class DocumentNormalizationAnswerRefusedError extends RepositoryKnowledgeError {
  readonly sourcePath: string;
  readonly sourceContentHash: string;

  constructor(
    message: string,
    source: { sourcePath: string; sourceContentHash: string },
    options?: ErrorOptions,
  ) {
    super("knowledge_compile_failed", message, undefined, options);
    this.sourcePath = source.sourcePath;
    this.sourceContentHash = source.sourceContentHash;
  }
}
