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
