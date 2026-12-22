// The layout harness's folders a removal left (Lervo ADE sessions, "Retiring a workspace"). It
// mounts the real removal notes in a place as wide as the start screen gives them, so
// `scripts/layout-left-folders.mjs` reads what a person sees of each folder and presses it.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { RemovalNotes } from "../../src/features/start/view/RemovalNotes";
import { useLeftFolders } from "../../src/features/workspaces";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";

/** Shows the notes afresh for `paths`; each folder a person opens is told to `opened`. */
export function leftFolders(
  root: Root,
  intl: IntlShape,
  paths: readonly string[],
  opened: (path: string) => void,
): void {
  const adapters = {
    files: { reveal: opened },
    commands: {},
    lists: {},
    clipboard: {},
  } as unknown as Adapters;
  useLeftFolders.setState({ paths: [] });
  flushSync(() => root.render(null));
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={adapters}>
          <div style={{ maxWidth: "var(--layout-start-max-width)" }}>
            <RemovalNotes />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
  flushSync(() => useLeftFolders.setState({ paths }));
}
