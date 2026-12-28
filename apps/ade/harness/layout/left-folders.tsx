// The layout harness's folders a removal left (Lervo ADE sessions, "Retiring a workspace"). It
// mounts the real removal notes in a place as wide as the start screen gives them, so
// `scripts/layout-left-folders.mjs` reads what a person sees of each folder and presses it.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { RemovalNotes } from "../../src/features/start/view/RemovalNotes/RemovalNotes";
import { useLeftFolders, useUnclosed, useWorkspaceStore } from "../../src/features/workspaces";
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
  useUnclosed.setState({ failures: [] });
  useWorkspaceStore.setState({ advertisedCommands: ["workspace.left"], workspaces: [] });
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

/** Shows the notes afresh for finished conversations with these titles, none of which closed. */
export function unclosed(
  root: Root,
  intl: IntlShape,
  titles: readonly (string | null)[],
  code: string,
): void {
  leftFolders(root, intl, [], [], () => undefined);
  const doneAt = "2026-11-24T01:00:00Z";
  const workspaces = titles.map((title, at) => ({
    workspaceId: `wsp_${String(at)}`,
    branch: "lervo/fix-the-build-1a2b3c",
    title,
    doneAt,
  })) as unknown as ReturnType<typeof useWorkspaceStore.getState>["workspaces"];
  flushSync(() => {
    useWorkspaceStore.setState({ workspaces });
    useUnclosed.setState({
      failures: workspaces.map(({ workspaceId }) => ({ workspaceId, doneAt, code })),
    });
  });
}
