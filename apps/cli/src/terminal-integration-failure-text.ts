const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What `terminal_integration_undo_failed` says: both causes, the files, and the way back. */
export const terminalIntegrationUndoFailedText = (failure: {
  error: unknown;
  undoError: unknown;
  hookPaths: readonly string[];
  undo: string;
}): string =>
  [
    `Lervo could not finish the terminal integration (${said(failure.error)}), and it could not put the provider hook files back (${said(failure.undoError)}).`,
    `These files may hold the Lervo hooks: ${failure.hookPaths.join(", ")}.`,
    `Undo: ${failure.undo}`,
  ].join(" ");

/** What a failed check says: whose bytes it judged, why it failed, and what became of the files. */
export const terminalVerificationFailedText = {
  unverified: (problem: string) => `The applied terminal integration did not verify: ${problem}.`,
  changedMeanwhile: (problem: string) =>
    `The hook files changed while Lervo checked them, so the check says nothing about the change it made: ${problem}.`,
  nothingChanged: "No provider hook file was changed.",
  restored: "The provider hook files were restored from their backup.",
} as const;
