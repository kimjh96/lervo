import { messageText } from "@lervo/message-catalog";

/** CAS failures that describe the stored object itself, so a retry cannot change the outcome. */
const PERSISTENT_CAS_FAILURES = new Set(["corrupt_object", "invalid_uri", "unsafe_path"]);

/**
 * What a failed read says of a stored object: `absent`, `invalid`, or null when it says nothing of
 * the object. A read that fails for another reason, such as EIO, EMFILE, or a lock, may succeed
 * later, so a caller never records it as a state of the object.
 */
export function storedObjectFailure(error: unknown): "absent" | "invalid" | null {
  const code = (error as { code?: unknown } | null)?.code;
  // ADR-0658: an object retention pruned is as absent as one never written.
  if (code === "not_found" || code === "pruned" || code === "knowledge_content_missing")
    return "absent";
  return typeof code === "string" && PERSISTENT_CAS_FAILURES.has(code) ? "invalid" : null;
}

/**
 * Stored content that is there and did not open now, such as with EIO, EMFILE, or a lock. It says
 * nothing of the content, so whoever needs it waits and reads again. `code` is the failure's own.
 */
export class StoredContentUnreadNow extends Error {
  constructor(
    readonly code: string,
    options: ErrorOptions,
  ) {
    super(messageText("knowledgeStore.contentUnreadNow", { code }), options);
    this.name = "StoredContentUnreadNow";
  }
}

/** The failure itself, or that the content did not open now when the failure is of the read. */
export function storedReadFailure(error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && storedObjectFailure(error) === null
    ? new StoredContentUnreadNow(code, { cause: error })
    : error;
}
