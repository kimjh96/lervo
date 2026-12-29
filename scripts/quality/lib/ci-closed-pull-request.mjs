// Ends a run whose pull request closed before the run began (ADR-1120). A landing cancels its runs when
// it closes, but GitHub can create one only after that, and it then ran all its jobs for nobody.
import { retryTransient } from "./ci-github-rest.mjs";

/** The plan step that calls this has two minutes, and every call may take 30 seconds. */
const ATTEMPTS = 2;

/** Cancels the run `current` when its pull request is closed; returns whether it did. */
export async function cancelWhenClosed({ api: givenApi, repository, current, sleep }) {
  if (current.event !== "pull_request") return false;
  const api = retryTransient(givenApi, { attempts: ATTEMPTS, sleep });
  const { state } = await api(`repos/${repository}/pulls/${current.pullRequest}`);
  if (state !== "closed") return false;
  await api(`repos/${repository}/actions/runs/${current.id}/cancel`, { method: "POST" });
  return true;
}
