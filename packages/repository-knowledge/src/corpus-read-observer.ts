import { resolve } from "node:path";

import type { ConceptReadStamps } from "./prepared-concept-reads.js";
import { QueryReadRecorder, type PreparedCorpusReads } from "./query-read-observation.js";
import { safePublicationPath } from "./repository-publication-files.js";
import type { RepositoryScanFingerprint } from "./scan-fingerprint.js";

/**
 * Observes what a preparation reads beyond the repository walk. Stored knowledge and publications
 * are recorded apart, because only the publications can be read again by themselves (ADR-1185).
 */
export class CorpusReadObserver {
  private readonly stored: QueryReadRecorder;
  private readonly beyondWalk: QueryReadRecorder;

  constructor(private readonly root: string) {
    this.stored = new QueryReadRecorder(root, Date.now);
    this.beyondWalk = new QueryReadRecorder(root, Date.now);
  }

  async storedKnowledge(signal?: AbortSignal): Promise<void> {
    await this.stored.storedKnowledge(signal);
  }

  /** Records the publications at these paths that the walk did not reach. */
  async publications(
    paths: readonly string[],
    walked: RepositoryScanFingerprint,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.beyondWalk.publications(
      paths,
      {
        directories: new Set(walked.directories.keys()),
        files: new Set(walked.files.keys()),
      },
      signal,
    );
  }

  /**
   * The stamps this preparation took before it read: stored knowledge from the recorder, a walked
   * publication from the scan's fingerprint, and any other publication from the recorder once it
   * observed the publications. A racy stamp vouches for nothing.
   */
  stamps(walked: RepositoryScanFingerprint | null): ConceptReadStamps {
    return {
      concept: (file) => this.stored.vouchedStamp(resolve(this.root, file)),
      publication: (path) => {
        const target = safePublicationPath(this.root, path);
        if (target === null) return undefined;
        // The walk keys a file by the path it joined onto the root, so this is the file at target.
        const file = walked?.files.get(path);
        if (file !== undefined) return file.racy ? undefined : { stamp: file.stamp, walked: true };
        const stamp = this.beyondWalk.vouchedStamp(target);
        return stamp === undefined ? undefined : { stamp, walked: false };
      },
    };
  }

  finish(): PreparedCorpusReads {
    return { stored: this.stored.finish(), publications: this.beyondWalk.finish() };
  }
}
