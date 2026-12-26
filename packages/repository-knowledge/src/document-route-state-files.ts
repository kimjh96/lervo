/**
 * How the classifier's private state files are kept (ADR-0476). The verdicts and the counts of
 * broken answers are paid provider work, so a file that is there and does not read is never taken
 * for an absent one: the next record would replace it and lose every verdict it held
 * (pli_da04f0ef).
 */
export interface DocumentRouteStateFiles {
  /**
   * The JSON of one file, by its path from the repository root; null when there is none. One that
   * is over `maximumBytes`, not JSON, or refused by `knows` is first kept aside whole and named to
   * the owner's agents, and then reads as null. It throws when the file can be neither read nor
   * kept, so nothing is written over it.
   */
  read(path: string, maximumBytes: number, knows: (value: unknown) => boolean): Promise<unknown>;
  /** Replaces one file whole or not at all; a value over `maximumBytes` is refused. */
  replace(path: string, maximumBytes: number, value: unknown): Promise<void>;
}
