// What the checks of an open landing that has not passed ask of the queue's step (ADR-1047): to wait,
// to start its run, or to end it. A landing with a pull request and one without ask the same.
import { landingVerdict } from "./landing-verdict.mjs";

/**
 * Does what the `checks` and the newest `run` of `landing` ask. Returns the `step` taken, or how the
 * landing `ended`: the reason and its values. `main` is the commit that its heads were joined on.
 */
export async function followChecks({ github, landing, run, checks, main, openedAt, now }) {
  let verdict = landingVerdict({ run, checks, openedAt, now });
  if (verdict.state === "stopped") {
    if (await github.rerun(run.id)) return { step: "reran" };
    verdict = verdict.refused;
  }
  const waits = verdict.state === "verifying";
  if (!run && (waits || verdict.reason === "checksSilent")) {
    // The step that opened it was cut off before it started the check, however long ago.
    try {
      await github.startCheck({ branch: landing.branch, head: landing.head, main });
      return { step: "check_started" };
    } catch (error) {
      if (waits) throw error;
    }
  }
  return waits ? { step: "verifying" } : { ended: verdict };
}
