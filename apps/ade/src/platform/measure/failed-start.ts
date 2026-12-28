// A start that fails while the person looks at another view (ADE craft rules, 17). The scripted core
// lets a start work for a while and then fails it, by the words its instruction begins with
// (`session-host/examples/interface/starts.rs`), so a scene turns away first, as a person does, and
// shows the sidebar's line and the card its press opens.

import { attach, cardAlert, cardHolds, press } from "./card";
import {
  atRest,
  type Report,
  shownProject,
  startScreenIn,
  turnToAnotherProject,
  turnToNewWork,
  waitFor,
  type WindowSize,
} from "./page";

/** Refused with `workspace_branch_exists`. */
const REFUSED = "Fix the login";
/** Refused with `provider_cli_unavailable`. */
const NO_PROVIDER = "Open the review and answer each comment with what changed.";
/** Never answered. */
const UNANSWERED = "Write the audit";
/** Never answered either, and as long as what a person writes. */
const LONG_UNANSWERED =
  "Rewrite the release notes for 0.27.29 so each line says what the person sees, " +
  "and check the two screenshots against the app.";

const line = () => document.querySelector<HTMLButtonElement>('nav [role="status"] button');

/** Starts `words`, turns to a new card, and waits until the sidebar's line tells of the failure. */
async function failsAway(words: string): Promise<void> {
  const before = line()?.textContent ?? "";
  await press(words);
  turnToNewWork();
  await waitFor(() => ((line()?.textContent ?? "") === before ? null : true));
  await atRest();
}

/** What the line and the card say, and what the card holds. */
async function told(): Promise<Report> {
  return {
    windowWidth: innerWidth,
    sidebarWidth: document.querySelector("nav")?.getBoundingClientRect().width ?? 0,
    project: shownProject(),
    line: line()?.textContent ?? "",
    ...(await cardHolds()),
  };
}

/** One start with no answer, at rest in the sidebar. */
export async function failedStart(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await failsAway(LONG_UNANSWERED);
  return told();
}

/** Three failed starts: the newest in the line, and how many more there are. */
export async function failedStarts(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  for (const words of [REFUSED, UNANSWERED, LONG_UNANSWERED]) await failsAway(words);
  return told();
}

/** A failed start of another project than the selected one. */
export async function failedStartElsewhere(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await failsAway(LONG_UNANSWERED);
  await turnToAnotherProject();
  await atRest();
  return told();
}

/** The card after a press on the line: its words, pictures and file are back, with the failure. */
async function openedAgain(size: WindowSize, words: string): Promise<Report> {
  await startScreenIn(size);
  await attach();
  await failsAway(words);
  line()?.click();
  await waitFor(cardAlert);
  await atRest();
  return told();
}

/** The card of a start with no answer, which may already exist. */
export const unansweredStartOpened = (size: WindowSize) => openedAgain(size, LONG_UNANSWERED);

/** The card of a start the core refused. */
export const refusedStartOpened = (size: WindowSize) => openedAgain(size, NO_PROVIDER);
