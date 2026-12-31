import type { RepositoryRegistration } from "@lervo/repository-registry";

import type { CoreLinkHandlers } from "./core-link-handlers.js";
import { watchListChanges } from "./core-link-list-changes.js";
import { withLervoCall } from "./lervo-command-detail.js";
import { keepOwnerWords, settleOwnerWords } from "./owner-words.js";
import { notingJoinFailures, RoomJoinFailures } from "./room-join-failures.js";
import { residentTurnChecks } from "./turn-check-resident.js";
import { turnCheckWaitsPath } from "./turn-check-waits.js";
import { HandedWaits } from "./work-handed-waits.js";
import { residentWorkLink } from "./work-link-resident.js";
import { KeptNotices, keptNoticesPath } from "./work-notices-kept.js";
import { joinWorkspaceRoom } from "./workspace-room.js";

/**
 * The handlers of the resident process (`lervo application serve --stdio`): the shared ones, with
 * what only a process that lives as long as its session host keeps. Each part that logs writes to
 * `report`, the session host's log, so a late turn end and a lost notice are seen there (pli_de01bf8e).
 */
export function residentCoreLinkHandlers(
  shared: CoreLinkHandlers,
  commands: ReadonlySet<string>,
  report: (message: string) => void,
  repositories: () => Promise<readonly RepositoryRegistration[]>,
): CoreLinkHandlers {
  // A refused join keeps its stage and cause for the call's delivery report (pli_4754061d).
  const joinFailures = new RoomJoinFailures();
  // The looks at the work records say what agents handed Lervo, and the conversation list shows it.
  const handed = new HandedWaits();
  return {
    ...shared,
    listWorkspaces: async () => {
      const { workspaces } = await shared.listWorkspaces();
      return { workspaces: handed.shownIn(workspaces, handed.lacks() ? await repositories() : []) };
    },
    joinRoom: notingJoinFailures(joinWorkspaceRoom, joinFailures),
    annotate: (content) => withLervoCall(content, commands),
    keepOwnerWords,
    settleOwnerWords,
    turnChecks: residentTurnChecks(turnCheckWaitsPath()),
    keptNotices: new KeptNotices(keptNoticesPath(), report),
    report,
    workLink: (notice) =>
      residentWorkLink(report, notice, joinFailures, {
        recordsRead: (root, ledger) => handed.read(root, ledger),
        rootsListed: (roots) => handed.among(roots),
      }),
    // Only the resident process watches: it lives as long as its session host listens.
    watchListChanges: (report) => {
      const watch = watchListChanges(report);
      const unfollow = handed.follow(() => report({ list: "workspaces" }));
      return {
        ready: watch.ready,
        stop: () => {
          unfollow();
          watch.stop();
        },
      };
    },
  };
}
