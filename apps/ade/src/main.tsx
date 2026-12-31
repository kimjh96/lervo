import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startMotionsOnTheirFrame } from "@lervo/ui";

import { App } from "./app/App";
import { restoreTeams } from "./features/agents";
import { restoreProjects } from "./features/projects";
import { restoreWorkspaces } from "./features/workspaces";
import { withMessages } from "./i18n/catalog";
import { shellApplication } from "./platform/application";
import { shellChoosers } from "./platform/choosers";
import { webClipboard } from "./platform/clipboard";
import { shellFiles } from "./platform/files";
import { canvasImages } from "./platform/images";
import { shellMenus } from "./platform/menus";
import { tauriNotifier } from "./platform/notifications";
import { SessionHostClient, SessionHostCommands, tauriTransport } from "./platform/session-host";
import { shellPageScrolls } from "./platform/page-scrolls";
import { localDrafts, localLists, localProjects, localTeams } from "./platform/storage";
import { shellLateLines } from "./platform/late-lines";
import { shellViewMoves } from "./platform/view-moves";
import { bindVisibility } from "./platform/visibility";
// `index.html` links the document's styles (`app/global.css`, which imports `@lervo/ui/base.css`
// first, and `app/launch.css`), so they apply before this script runs.
import "@lervo/ui/motion.css";

// The composition root: it builds each adapter once and hands them to the application. Nothing
// here waits, so the session host connection starts as soon as the script runs (ADE performance,
// cold start); `lervo:` marks time each step for the interface harness.

performance.mark("lervo:main");

const container = document.getElementById("root");
if (container === null) throw new Error("index.html has no #root element.");

bindVisibility();
startMotionsOnTheirFrame(document);

const notifier = tauriNotifier();
const host = new SessionHostClient(tauriTransport());
const adapters = {
  host,
  replacement: host,
  application: shellApplication(),
  commands: new SessionHostCommands(host),
  drafts: localDrafts(async () => (await import("./app/draft-images")).draftImages()),
  lists: localLists(),
  teams: localTeams(),
  clipboard: webClipboard(),
  images: canvasImages(),
  files: shellFiles(),
  choosers: shellChoosers(),
  menus: shellMenus(),
  projects: localProjects(),
  viewMoves: shellViewMoves(),
  lateLines: shellLateLines(),
  pageScrolls: shellPageScrolls(),
};
host.start();
// The lists and teams kept from the last launch stand in until the core answers.
restoreWorkspaces(adapters.lists);
restoreTeams(adapters.teams);
restoreProjects(adapters.projects);

createRoot(container).render(
  <StrictMode>
    <App adapters={adapters} notifier={notifier} />
  </StrictMode>,
);

// The interface harness, only when the shell was started to measure (ADE performance).
const measurement = (globalThis as { __LERVO_MEASURE__?: { scenario: string } }).__LERVO_MEASURE__;
if (measurement !== undefined)
  void withMessages("measure", () => import("./platform/measure")).then(({ runMeasurement }) =>
    runMeasurement(measurement.scenario, host, adapters.commands),
  );
