/**
 * What the code-name check read before: private state beside the suspicion store that the next
 * check rebuilds when it is gone, damaged, or made under other rules.
 */

import type { CodeNameVerdict } from "./document-code-name-history.js";
import type { CodeNameSources } from "./document-code-name-sources.js";
import {
  DOCUMENT_FRESHNESS_SUSPICION_ROOT,
  readSuspicionFile,
  writeSuspicionFile,
} from "./document-freshness-suspicion-files.js";
import type { DocumentCodeNameMention } from "./document-named-identifiers.js";

const STATE_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/code-names.json`;

/** A document's mentions at one blob, and the verdicts on those no source holds. */
export interface JudgedDocument {
  blob: string;
  mentions: DocumentCodeNameMention[];
  verdicts: Map<string, CodeNameVerdict>;
  /**
   * What the `undated` verdicts were read from (`CodeNameHistory`): they are asked again once it
   * differs, and none are kept while it is null. The other verdicts hold for the blob.
   */
  undatedFrom: string | null;
}

export interface CodeNameState {
  sources: CodeNameSources;
  documents: Map<string, JudgedDocument>;
}

interface StoredState {
  schemaVersion: 1;
  rules: string;
  commit: string;
  holders: [name: string, path: string, blob: string][];
  absent: string[];
  documents: [
    path: string,
    blob: string,
    mentions: [name: string, lines: number[]][],
    verdicts: [name: string, verdict: CodeNameVerdict][],
    undatedFrom: string | null,
  ][];
}

/** The kept state made under `rules`, or null when there is none to go on from. */
export async function readCodeNameState(
  root: string,
  rules: string,
): Promise<CodeNameState | null> {
  const file = await readSuspicionFile(root, STATE_PATH);
  if (file.status !== "read") return null;
  const stored = file.value as Partial<StoredState> | null;
  if (stored?.schemaVersion !== 1 || stored.rules !== rules) return null;
  try {
    return {
      sources: {
        commit: stored.commit!,
        holders: new Map(stored.holders!.map(([name, path, blob]) => [name, { path, blob }])),
        absent: new Set(stored.absent),
      },
      documents: new Map(
        stored.documents!.map(([path, blob, mentions, verdicts, undatedFrom]) => [
          path,
          {
            blob,
            mentions: mentions.map(([name, lines]) => ({ name, lines })),
            verdicts: new Map(verdicts),
            undatedFrom,
          },
        ]),
      ),
    };
  } catch {
    // Another shape under the same rules is damage, and everything here can be read again.
    return null;
  }
}

export async function writeCodeNameState(
  root: string,
  rules: string,
  state: CodeNameState,
): Promise<void> {
  const stored: StoredState = {
    schemaVersion: 1,
    rules,
    commit: state.sources.commit,
    holders: [...state.sources.holders].map(([name, { path, blob }]) => [name, path, blob]),
    absent: [...state.sources.absent],
    documents: [...state.documents].map(([path, { blob, mentions, verdicts, undatedFrom }]) => [
      path,
      blob,
      mentions.map(({ name, lines }) => [name, lines]),
      [...verdicts],
      undatedFrom,
    ]),
  };
  await writeSuspicionFile(root, STATE_PATH, stored);
}
