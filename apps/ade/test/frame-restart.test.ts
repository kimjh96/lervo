// The window's frame hands the footer how many agents a restart would stop, so the notice never says
// that nothing stops beside an agent at work (Bora, pli_0914a7e1).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { Frame } from "../src/app/Frame/Frame";

const { footer, nothing } = vi.hoisted(() => ({
  footer: { stops: [] as number[] },
  nothing: () => null,
}));

vi.mock("../src/features/connection", () => ({
  FooterNotices: ({ stops }: { stops: number }) => {
    footer.stops.push(stops);
    return null;
  },
  preloadFooterNotices: nothing,
  useConnectionStore: (read: (store: object) => unknown) => read({ state: "connected" }),
}));
vi.mock("../src/features/conversation", () => ({ preloadConversation: nothing }));
vi.mock("../src/features/workspace-header", () => ({ preloadWorkspaceHeader: nothing }));
vi.mock("../src/features/agents", () => ({
  AgentList: nothing,
  AgentSheets: nothing,
  WorkingMarks: nothing,
  managesAgents: () => true,
  teamShown: () => true,
  preloadAgentProfile: nothing,
  preloadAgentSheets: nothing,
  preloadHireMenu: nothing,
  preloadParticipantsMenu: nothing,
  useAgentStore: () => true,
}));
vi.mock("../src/features/projects", () => ({
  AddProjectSheet: nothing,
  ProjectSwitcher: nothing,
  preloadProjectSheet: nothing,
  useCurrentProject: () => null,
}));
vi.mock("../src/features/start", () => ({
  FailedStarts: nothing,
  preloadAddedHooksNotice: nothing,
  preloadFailedStarts: nothing,
  preloadFirstRunWelcome: nothing,
  preloadRemovalNotes: nothing,
  showsNewWork: () => false,
  useFirstRun: () => ({ folded: false }),
  useSurface: () => ({ key: "start" }),
}));
vi.mock("../src/features/workspaces", async () => ({
  agentsARestartStops: (await import("../src/features/workspaces/model")).agentsARestartStops,
  ListsWait: nothing,
  WorkspaceList: nothing,
  useClosesFinishedSubConversations: nothing,
  useWorkspaceStore: (read: (store: object) => unknown) =>
    read({
      workspaces: [{ workspaceId: "wsp_1", agentId: "agt_eren", sessionId: "s1" }],
      statuses: { s1: "idle" },
      backgrounds: {
        s1: { tasks: [{ id: "t", kind: "command", description: "Tests", startedAtMs: 1 }] },
      },
      advertisedCommands: [],
    }),
}));
vi.mock("../src/ports", () => ({
  useApplicationCommands: nothing,
  useListCache: nothing,
  useSessionHost: nothing,
}));
vi.mock("../src/app/MainArea", () => ({ MainArea: nothing }));
vi.mock("../src/app/TitleBar", () => ({ TitleBar: nothing }));

it("hands the footer the agents whose work a restart stops", () => {
  renderToStaticMarkup(createElement(Frame));
  expect(footer.stops).toEqual([1]);
});
