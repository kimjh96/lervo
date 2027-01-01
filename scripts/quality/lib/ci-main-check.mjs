// Which Code quality runs judge a commit of `main` (ADR-1192). GitHub starts one for each push, but
// not for a merge made with the Actions token, so the landing step dispatches that one itself. Both
// plan, verify, and count the same way. The daily run is neither: it reuses nothing and judges its
// own commit late.
import { MAIN_BRANCH, MAIN_REF } from "./ci-main-moved.mjs";

const PUSH = "push";
const MAIN_CHECK_EVENTS = new Set([PUSH, "workflow_dispatch"]);
/** The event that both kinds of a main check plan as. */
export const MAIN_CHECK_PLANS_AS = PUSH;

/** Whether the present job belongs to a check of `main`; `event` and `ref` are GitHub's names. */
export const checksMain = ({ event, ref }) => ref === MAIN_REF && MAIN_CHECK_EVENTS.has(event);

/** Whether a run GitHub lists is a check of `main`. */
export const isMainCheck = ({ event, head_branch: branch }) =>
  branch === MAIN_BRANCH && MAIN_CHECK_EVENTS.has(event);
