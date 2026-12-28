// The layout harness's folders a removal left (Lervo ADE sessions, "Retiring a workspace"). It
// mounts the real removal notes in a place as wide as the start screen gives them, so
// `scripts/layout-left-folders.mjs` reads what a person sees of each folder and presses it.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { RemovalNotes } from "../../src/features/start/view/RemovalNotes/RemovalNotes";
import { useLeftFolders, useWorkspaceStore } from "../../src/features/workspaces";
import {
  reloadWorkspaces,
  useClosesFinishedSubConversations,
} from "../../src/features/workspaces/model";
import { RequestFailure } from "../../src/ports";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";

type Unread = ReturnType<typeof useLeftFolders.getState>["unread"];

/**
 * Shows the notes afresh for `paths` and the removals in `unread`; each folder a person opens is
 * told to `opened`. The core never answers a second read, so the wait stays to be looked at.
 */
export function leftFolders(
  root: Root,
  intl: IntlShape,
  paths: readonly string[],
  unread: Unread,
  opened: (path: string) => void,
): void {
  const adapters = {
    files: { reveal: opened },
    commands: { run: () => new Promise(() => undefined) },
    lists: {},
    clipboard: {},
  } as unknown as Adapters;
  useLeftFolders.setState({ paths: [], unread: [], checking: false });
  useWorkspaceStore.setState({ advertisedCommands: ["workspace.left"] });
  flushSync(() => root.render(null));
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={adapters}>
          <div style={{ maxWidth: "var(--layout-start-max-width)" }}>
            <RemovalNotes />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
  flushSync(() => useLeftFolders.setState({ paths, unread }));
}

/** Closes the finished conversations as the frame does, and shows what that leaves. */
function Closing({ ports }: { ports: Parameters<typeof useClosesFinishedSubConversations>[0] }) {
  useClosesFinishedSubConversations(ports);
  return (
    <div style={{ maxWidth: "var(--layout-start-max-width)" }}>
      <RemovalNotes />
    </div>
  );
}

/**
 * Lists finished sub-conversations with these titles and lets Lervo close them by itself; the core
 * never answers a close, which fails with `code`.
 */
export async function unclosed(
  root: Root,
  intl: IntlShape,
  titles: readonly (string | null)[],
  code: string,
): Promise<void> {
  const workspaces = titles.map((title, at) => ({
    workspaceId: `wsp_${String(at)}`,
    projectId: "prj_one",
    repositoryName: "web",
    branch: "lervo/fix-the-build-1a2b3c",
    title,
    provider: "claude",
    conversationMode: "native",
    sessionId: `ses_${String(at)}`,
    preparedAt: "2026-11-24T00:00:00Z",
    parentWorkspaceId: "wsp_parent",
    doneAt: "2026-11-24T01:00:00Z",
  }));
  const commands = {
    run: (name: string) =>
      name === "workspace.retire"
        ? Promise.reject(new RequestFailure(code))
        : Promise.resolve(
            name === "workspace.list" ? { workspaces, commands: [] } : { repositories: [] },
          ),
  };
  const adapters = {
    host: { onMessage: () => () => undefined },
    commands,
    lists: { load: () => null, save: () => undefined },
  } as unknown as Adapters;
  flushSync(() => root.render(null));
  await reloadWorkspaces(adapters.commands);
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={adapters}>
          <Closing ports={adapters} />
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}
