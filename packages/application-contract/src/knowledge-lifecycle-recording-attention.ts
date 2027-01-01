// pli_42d80b6b: what the attention report shows when the resident could not record the lifecycle.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * The resident's latest recording of the knowledge lifecycle was not kept, so the report shows an
 * earlier entry, or none. Gone once the lifecycle is recorded again, by the resident or a command.
 */
export interface KnowledgeLifecycleRecordingFailedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_lifecycle_recording_failed";
  state: "observed";
  step: "recording";
  /** Why the latest recording was not kept, its fixed code first, at most 200 characters. */
  code: string;
  /** The first failed recording since one was last kept, and the newest. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** Failed recordings since one was last kept. */
  failures: number;
}
