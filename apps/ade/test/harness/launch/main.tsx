// The launch harness's page (ADE motion, "Launch"). It mounts the whole application, as `main.tsx`
// does, on a core whose answers come when the scene says, so `scripts/check-launch.mjs` can hold the
// first lists or the agents back and read where the sidebar's rows stand in every frame.
//
// It lives outside `src`, as the catalog does: the app's own bundle never includes it.
import { createRoot } from "react-dom/client";
import { startMotionsOnTheirFrame } from "@lervo/ui";

import { App } from "../../../src/app/App";
import { restoreTeams } from "../../../src/features/agents";
import { restoreProjects } from "../../../src/features/projects";
import { restoreWorkspaces } from "../../../src/features/workspaces";
import { localLists, localProjects, localTeams } from "../../../src/platform/storage";
import { type Adapters, type ApplicationVersions, RequestFailure } from "../../../src/ports";
import "../../../src/app/global.css";
import "../../../src/app/launch.css";
import "@lervo/ui/motion.css";

// The launch budget counts from the page's start. How long a machine takes to load this page is not
// the launch's, so its clock starts here, and every time of a scene counts from the same moment.
const loadedAt = performance.now();
performance.now = () => Performance.prototype.now.call(performance) - loadedAt;

/** What the core answers to one command, and when, in ms after the page loaded. */
interface Answer {
  readonly atMs: number;
  /** The answer, or none for a command the core refuses. */
  readonly result?: unknown;
}

/** The scene the check hands the page before it loads. */
const { answers, versions } = (
  globalThis as unknown as {
    __scene: { answers: Record<string, Answer>; versions?: ApplicationVersions };
  }
).__scene;

const until = (atMs: number) =>
  new Promise((done) => setTimeout(done, Math.max(0, atMs - performance.now())));

const run = async (command: string) => {
  const answer = answers[command];
  if (answer === undefined) return new Promise(() => undefined);
  await until(answer.atMs);
  if (answer.result === undefined) throw new RequestFailure("application_failed");
  return answer.result;
};

/** Adapters that do nothing: the harness sends nothing anywhere. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});
const nothing = () => undefined;
const host = {
  connection: "connected",
  identity: null,
  request: () => new Promise(() => undefined),
  post: () => new Promise(() => undefined),
  send: () => Promise.resolve(),
  onMessage: () => nothing,
  onState: () => nothing,
  onIdentity: () => nothing,
};
const drafts = {
  read: () => "",
  write: nothing,
  save: () => true,
  unkept: () => false,
  watch: () => nothing,
  readImages: () => Promise.resolve([]),
  writeImages: () => Promise.resolve(true),
};
const given: Record<string, unknown> = {
  host,
  replacement: host,
  commands: { run },
  drafts,
  lists: localLists(),
  teams: localTeams(),
  projects: localProjects(),
  // The shell says nothing about itself, so no notice joins the sidebar, unless the scene gives the
  // versions whose update the footer names.
  application: new Proxy(
    {},
    {
      get: (_target, key) => () =>
        key === "versions" && versions !== undefined
          ? Promise.resolve(versions)
          : new Promise(() => undefined),
    },
  ),
};
const adapters = new Proxy({} as Adapters, {
  get: (_target, key) => given[String(key)] ?? quiet,
});

startMotionsOnTheirFrame(document);
restoreWorkspaces(adapters.lists);
restoreTeams(adapters.teams);
restoreProjects(adapters.projects);
const root = document.getElementById("root");
if (root === null) throw new Error("The harness page has no #root element.");
createRoot(root).render(<App adapters={adapters} notifier={{ notify: nothing } as never} />);
