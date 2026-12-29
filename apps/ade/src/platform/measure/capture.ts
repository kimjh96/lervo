// The scenes `scripts/capture-window.mjs` captures in the real window (ADE craft rules, 17). The
// shell opens a capture's window in the appearance its scenario names, native material included,
// so a scene sets no theme of its own: it stages its state, waits for it to paint, and reports what
// the page shows, which the script checks before it keeps a frame.

import type { ApplicationCommands } from "../../ports/session-host";
import { hooksBlocked, hooksInstalled, hooksUndone } from "./added-hooks";
import {
  failedStart,
  failedStartElsewhere,
  failedStarts,
  refusedStartOpened,
  unansweredStartOpened,
} from "./failed-start";
import { draftNotSaved, roomLines, turnLines } from "./failure-lines";
import { firstRun, firstRunLit } from "./first-run";
import { heldAnswer, heldAnswerClosed, heldAnswerOpened } from "./held-answer";
import { imagePreparing } from "./image-preparing";
import { startScreen, type Report, type WindowSize } from "./page";
import {
  agentRenameRefused,
  agentsUnread,
  attentionUnread,
  hireRefused,
  projectRenameRefused,
  titleRefused,
} from "./refused-changes";
import {
  folderLeft,
  foldersUnread,
  HOLDS_ONLY_COPY,
  PARTLY_REMOVED,
  removalRefused,
  UNREADABLE,
} from "./removal";
import { draftBack, startCutOff } from "./restarted";
import { joinedImages, joinPartly, joinRefused, replySending } from "./sent-replies";

/** Stages one state, running the core's commands where the state needs them. */
type Scene = (commands: ApplicationCommands) => Promise<Report>;

/** The appearance the page shows, as the window's own appearance gives it to the stylesheet. */
const appearance = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

/** The start screen, once it has painted. */
async function start(): Promise<Report> {
  await startScreen();
  return { appearance: appearance() };
}

/** A scene that reports what it staged and the appearance it shows in. */
const shown =
  (scene: Scene): Scene =>
  async (commands) => ({
    ...(await scene(commands)),
    appearance: appearance(),
  });

/** One scene in light and dark, in the window as it opens and at its smallest. */
function everyWindow(
  name: string,
  scene: (size: WindowSize) => Promise<Report>,
): Record<string, Scene> {
  const opened = shown(() => scene("opened"));
  const smallest = shown(() => scene("smallest"));
  return {
    [`${name}-light`]: opened,
    [`${name}-dark`]: opened,
    [`${name}-smallest-light`]: smallest,
    [`${name}-smallest-dark`]: smallest,
  };
}

/** Each capture scene, by the scenario name the shell's window opens with. */
export const captureScenes: Record<string, Scene> = {
  "start-light": start,
  "start-dark": start,
  "first-run-light": shown(firstRun),
  "first-run-dark": shown(firstRun),
  "first-run-lit-light": shown(firstRunLit),
  "first-run-lit-dark": shown(firstRunLit),
  "hooks-installed-light": shown(hooksInstalled),
  "hooks-installed-dark": shown(hooksInstalled),
  "hooks-blocked-light": shown(hooksBlocked),
  "hooks-blocked-dark": shown(hooksBlocked),
  "hooks-undone-light": shown(hooksUndone),
  "hooks-undone-dark": shown(hooksUndone),
  "held-answer-light": shown(heldAnswer),
  "held-answer-dark": shown(heldAnswer),
  "held-answer-opened-light": shown(heldAnswerOpened),
  "held-answer-opened-dark": shown(heldAnswerOpened),
  "held-answer-closed-light": shown(heldAnswerClosed),
  "held-answer-closed-dark": shown(heldAnswerClosed),
  "image-preparing-light": shown(imagePreparing),
  "image-preparing-dark": shown(imagePreparing),
  ...everyWindow("failed-start", failedStart),
  ...everyWindow("failed-starts", failedStarts),
  ...everyWindow("failed-elsewhere", failedStartElsewhere),
  ...everyWindow("start-unanswered", unansweredStartOpened),
  ...everyWindow("start-refused", refusedStartOpened),
  ...everyWindow("removal-refused", (size) => removalRefused(HOLDS_ONLY_COPY, size)),
  ...everyWindow("partly-removed", (size) => removalRefused(PARTLY_REMOVED, size)),
  ...everyWindow("folder-left", folderLeft),
  ...everyWindow("removal-unread", (size) => removalRefused(UNREADABLE, size)),
  ...everyWindow("folders-unread", (size) => foldersUnread(size)),
  ...everyWindow("members-unknown", (size) => foldersUnread(size, true)),
  ...everyWindow("agents-unread", agentsUnread),
  ...everyWindow("hire-refused", hireRefused),
  ...everyWindow("agent-refused", agentRenameRefused),
  ...everyWindow("project-refused", projectRenameRefused),
  ...everyWindow("title-refused", titleRefused),
  ...everyWindow("attention-unread", attentionUnread),
  ...everyWindow("room-lines", roomLines),
  ...everyWindow("turn-lines", turnLines),
  ...everyWindow("draft-not-saved", draftNotSaved),
  ...everyWindow("reply-sending", replySending),
  ...everyWindow("joined-images", joinedImages),
  ...everyWindow("join-refused", joinRefused),
  ...everyWindow("join-partly", joinPartly),
  ...everyWindow("draft-back", draftBack),
  ...everyWindow("start-cut-off", startCutOff),
};
