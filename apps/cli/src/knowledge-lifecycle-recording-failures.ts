// The resident records the knowledge lifecycle with nobody reading what came of it. Until
// pli_42d80b6b it dropped why a recording was not kept, so attention showed an old entry and no
// cause. The latest failure stays here until the lifecycle is recorded again, and the attention
// report shows it as `knowledge_lifecycle_recording_failed`.
import {
  DetachedRunFailures,
  detachedRunFailureCode,
  type DetachedRunFailure,
} from "@lervo/repository-knowledge-runtime";

import type { KnowledgeLifecycleRecording } from "./terminal-knowledge-lifecycle-inspection.js";

/** `recording`: the inspection of the repository's present files and the entry written for it. */
const RECORDING = "recording";

export type KnowledgeLifecycleRecordingFailure = DetachedRunFailure<typeof RECORDING>;

/** One private record per repository, beside the recorded lifecycle itself. */
export const KNOWLEDGE_LIFECYCLE_RECORDING_FAILURES =
  ".lervo/state/terminal-integration/knowledge-lifecycle-recording-failures.json";

export const knowledgeLifecycleRecordingFailures = new DetachedRunFailures(
  KNOWLEDGE_LIFECYCLE_RECORDING_FAILURES,
  [RECORDING],
);

/** Told why what became of a recording could not be kept, and what that was. */
export type TellUnkeptRecording = (root: string, why: string) => void;

/**
 * Keeps what became of one recording. A recording the files moved past says nothing of whether one
 * can succeed, so it leaves an earlier failure as it is.
 */
export async function keepKnowledgeLifecycleRecording(
  root: string,
  recording: KnowledgeLifecycleRecording,
  tellUnkept: TellUnkeptRecording,
): Promise<void> {
  if (recording.status === "repository_changed") return;
  const code = recording.status === "recorded" ? null : recording.code;
  try {
    await knowledgeLifecycleRecordingFailures.keep(root, RECORDING, code, new Date());
  } catch (error) {
    tellUnkept(root, `${detachedRunFailureCode(error)} (${code ?? recording.status})`);
  }
}
