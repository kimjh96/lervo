// The layout harness's added project (Lervo ADE projects, "Adding a project"). It mounts the real
// notice in a place as wide as the start screen gives it and adds a project through the feature's
// own model, so `scripts/layout-added-hooks.mjs` reads what a person sees and presses it.
import type { ApplicationResults } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { addFolder, useAddedHooks } from "../../src/features/projects/model";
import { AddedHooksNotice } from "../../src/features/start/view/AddedHooksNotice/AddedHooksNotice";
import { useWorkspaceStore } from "../../src/features/workspaces";
import { RequestFailure } from "../../src/ports";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";

/** The core's answers: to the add, and to an undo; an undo without an answer stays waiting. */
export interface ShownHooks {
  readonly added: ApplicationResults["project.add"];
  readonly undo?: { ownerRelease: string } | { coreCode: string };
  /** Whether the core undoes the hooks itself. */
  readonly undoes?: boolean;
  /** Whether the clipboard refuses. */
  readonly noClipboard?: boolean;
}

function answer(shown: ShownHooks, command: string): Promise<unknown> {
  const { added, undo } = shown;
  const commands = shown.undoes === false ? [] : ["project.hooks.undo"];
  if (command === "project.add") return Promise.resolve(added);
  if (command === "workspace.list") return Promise.resolve({ workspaces: [], commands });
  if (command === "repository.list") return Promise.resolve({ repositories: [added] });
  if (undo === undefined) return new Promise(() => undefined);
  if ("coreCode" in undo)
    return Promise.reject(new RequestFailure("application_failed", { coreCode: undo.coreCode }));
  return Promise.resolve({ projectId: added.projectId, restoredPaths: [], ...undo });
}

/** Adds a project afresh; what the person opens and copies is told to `heard`. */
export function addedHooks(
  root: Root,
  intl: IntlShape,
  shown: ShownHooks,
  heard: { opened: (path: string) => void; copied: (text: string) => void },
): void {
  const commands = { run: (command: string) => answer(shown, command) };
  const lists = { load: () => null, save: () => undefined };
  const adapters = {
    files: { reveal: heard.opened },
    clipboard: {
      copy: (text: string) => {
        if (shown.noClipboard === true) return Promise.reject(new Error("refused"));
        heard.copied(text);
        return Promise.resolve();
      },
    },
    commands,
    lists,
  } as unknown as Adapters;
  useAddedHooks.getState().dismiss();
  useWorkspaceStore.setState({ repositories: [] });
  flushSync(() => root.render(null));
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={adapters}>
          <div style={{ maxWidth: "var(--layout-start-max-width)" }}>
            <AddedHooksNotice />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
  void addFolder(
    {
      commands,
      lists,
      memory: { selected: () => null, select: () => undefined },
    } as unknown as Parameters<typeof addFolder>[0],
    shown.added.root,
  );
}
