// What a guard's run says of the stop of every proof (ADR-1215), as GitHub Actions annotations.

/** The stop for `finding` is written. */
export const proofsStoppedNotice = ({ cause, run }) =>
  `::warning title=Every proof is stopped::${cause} in run ${run}. Every run tests everything until the cause is repaired (ADR-1215).\n`;

/** The stop could not be written; `error` says why. */
export const stopNotWrittenNotice = ({ message }) =>
  `::error title=The stop of every proof is not written::${message}. The mark of the red main keeps it, and the next guard tries again.\n`;
