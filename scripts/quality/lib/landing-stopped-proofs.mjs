// Whether a landing that passed may merge although proofs are stopped (ADR-1215). Every merge on the
// pass of a landing's check asks it, whether the landing has a pull request or is one head.

/** The step that closes a landing because proofs its check relied on were stopped. */
export const PROOFS_STOPPED = "proofs_stopped";
/** The step while nobody can read whether proofs are stopped. */
const PROOF_STOP_UNREAD = "proof_stop_unread";
/** How long after its check a landing waits for a stop that does not read, before it closes. */
export const PROOF_STOP_UNREAD_LIMIT_MS = 10 * 60_000;

/**
 * The step that stands before the merge of `landing`, whose check `run` may have left tests out, or
 * `null`. A choice on a stopped tree leaves nothing out, so one that did was made before `stop`
 * (ADR-1183, decision 10), however often its run was tried again. A stop that does not read may be
 * read soon; after the limit the landing closes, since the choice of the next one then leaves nothing
 * out either. The heads of a closed landing still ask, and their next check tests everything.
 */
export async function stoppedProofStep({ github, landing, run, stop, now }) {
  if (stop === null || run === null || !(await github.leftProvenOut(run))) return null;
  if (!stop.read && now - Date.parse(run.updated_at) < PROOF_STOP_UNREAD_LIMIT_MS)
    return PROOF_STOP_UNREAD;
  await github.close(landing);
  return PROOFS_STOPPED;
}
