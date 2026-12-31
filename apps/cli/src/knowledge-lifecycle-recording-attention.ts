import type {
  DetachedRunRecordUnreadableAttentionItemV1,
  KnowledgeLifecycleRecordingFailedAttentionItemV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";
import type { DetachedRunReading } from "@lervo/repository-knowledge-runtime";

import { detachedRunFailuresOf } from "./detached-run-attention.js";
import type { KnowledgeLifecycleRecordingFailure } from "./knowledge-lifecycle-recording-failures.js";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";

/** Why the resident's latest recording of the knowledge lifecycle was not kept (pli_42d80b6b). */
export function knowledgeLifecycleRecordingAttentionItems(
  reading: DetachedRunReading<KnowledgeLifecycleRecordingFailure["step"]> | null | undefined,
  observedAt: Date,
): (
  KnowledgeLifecycleRecordingFailedAttentionItemV1 | DetachedRunRecordUnreadableAttentionItemV1
)[] {
  return detachedRunFailuresOf("knowledge_lifecycle_recording", reading, (failures) =>
    failures.map((failure): KnowledgeLifecycleRecordingFailedAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "knowledge_lifecycle_recording_failed",
      itemId: `knowledge_lifecycle_recording_failed:${failure.step}`,
      state: "observed",
      step: failure.step,
      code: failure.code,
      firstAt: failure.firstAt,
      since: failure.lastAt,
      ageSeconds: Math.max(
        0,
        Math.floor((observedAt.getTime() - new Date(failure.firstAt).getTime()) / 1000),
      ),
      failures: failure.failures,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: messageText("attention.lifecycleRecording.instruction", {
        failures: failure.failures,
        firstAt: failure.firstAt,
        lastAt: failure.lastAt,
        code: failure.code,
      }),
    })),
  );
}

/** The resident records again by itself; an agent removes a cause that stays. */
export function knowledgeLifecycleRecordingStep(
  item: KnowledgeLifecycleRecordingFailedAttentionItemV1,
) {
  return {
    actor: KNOWLEDGE_RESIDENT_ACTOR,
    waitingSince: item.firstAt,
    recommendation: messageText("attention.lifecycleRecording.next"),
  };
}
