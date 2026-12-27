import { useEffect, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { DisclosureCaret, InlineAlert, ListRow, Presence, StatusDot } from "@lervo/ui";

import {
  ChunkFailure,
  type ChunkState,
  useViewChunk,
  VIEW_UNAVAILABLE,
  viewChunk,
} from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import { isCommandKey } from "../../../../platform/keyboard";
import { useFiles, useMenus } from "../../../../ports";
import { useWorkspaceStore } from "../../../workspaces";
import { selectProject } from "../../model/controller";
import {
  managesProjects,
  projectName,
  projectsNeedingYou,
  shortcutProject,
} from "../../model/decisions";
import { useAddStore } from "../../model/add";
import { useCurrentProject, useProjectDependencies } from "../../model/hooks";
import { useProjectStore } from "../../model/store";
import type { ProjectMenuContext } from "../project-menu";
import type * as Surface from "./surface";
import { useAddProject } from "../add-project";
import { ProjectMark } from "../ProjectMark/ProjectMark";
import styles from "./ProjectSwitcher.module.css";

// The list, the menu, and the name field load when the row is first pointed at or focused, so the
// start screen's bundle carries only the row (ADE performance, bundle budget). The list shows only
// once its module is loaded, so its space opens to its full size (ADE motion, "Space"). A module
// that could not load says so in the switcher's failure line, which offers Restart, since in
// headless WebKit a module that could not load failed again in the same page.
const surfaceChunk = viewChunk(() => withMessages("project-switcher", () => import("./surface")));

/**
 * The sidebar's first row (Lervo ADE projects, "The switcher"): the selected project's mark and
 * name, with a dot when another project's workspaces need the owner. It shows the list of
 * projects below it. A double-click edits the name in place; the context menu changes the logo,
 * renames, shows the folder in Finder, or removes the project from Lervo. `⌘1`–`⌘9` select a
 * project, and Escape closes the list. With no project, nothing shows here.
 */
export function ProjectSwitcher() {
  const intl = useIntl();
  const dependencies = useProjectDependencies();
  const menus = useMenus();
  const files = useFiles();
  const workspaces = useWorkspaceStore((store) => store.workspaces);
  const statuses = useWorkspaceStore((store) => store.statuses);
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  const expanded = useProjectStore((store) => store.expanded);
  const renaming = useProjectStore((store) => store.renaming);

  const current = useCurrentProject();
  const { memory } = dependencies;
  const surfaceState = useViewChunk(surfaceChunk, false);
  const surface = surfaceState.kind === "loaded" ? surfaceState.view : null;
  const ensure = (then: (module: typeof Surface) => void = () => undefined) =>
    void surfaceChunk.load().then((module) => {
      if (module !== null) then(module);
    });
  const preload = () => ensure();
  const context: ProjectMenuContext = {
    intl,
    menus,
    files,
    dependencies,
    managed: managesProjects(advertised),
  };

  // ⌘1 to ⌘9 select the projects in list order, as the list shows.
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const project = shortcutProject(useWorkspaceStore.getState().repositories, event.key);
      if (project === undefined || !isCommandKey(event, event.key)) return;
      event.preventDefault();
      selectProject(memory, project.projectId);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [memory]);

  useEscapeCloses(expanded);

  // ⌘O opens a folder as a project, as "Open Folder" in the Add Project menu shows.
  const add = useAddProject();
  const openFolder = useRef(add.openFolder);
  useEffect(() => {
    openFolder.current = add.openFolder;
  });
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!isCommandKey(event, "o")) return;
      if (!managesProjects(useWorkspaceStore.getState().advertisedCommands)) return;
      event.preventDefault();
      openFolder.current();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  if (current === null) return null;
  const elsewhere = [...projectsNeedingYou(workspaces, statuses)].some(
    (projectId) => projectId !== current.projectId,
  );

  return (
    <section
      className={styles.switcher}
      aria-label={intl.formatMessage({ id: "projects.label" })}
      onPointerEnter={preload}
      onFocus={preload}
    >
      {/* motion: Renaming in place */}
      {renaming === current.projectId && surface !== null ? (
        <surface.RenameField
          project={current}
          leading={<ProjectMark project={current} size="md" />}
          dependencies={dependencies}
        />
      ) : (
        <ListRow
          current={false}
          expanded={expanded}
          accessibleName={intl.formatMessage(
            { id: "projects.current" },
            { name: projectName(current) },
          )}
          // The second click of a double-click edits the name instead of closing the list.
          onClick={(event) => {
            if (event.detail > 1) return;
            ensure(() => useProjectStore.setState({ expanded: !expanded }));
          }}
          onDoubleClick={() => {
            if (context.managed)
              ensure(() =>
                useProjectStore.setState({ renaming: current.projectId, expanded: false }),
              );
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            ensure((module) => module.showProjectMenu(context, current));
          }}
          // Switching projects crossfades the mark and name in place, as the lists below do.
          leading={
            <Presence dwell={false} as="span" contentKey={current.projectId}>
              <ProjectMark project={current} size="md" />
            </Presence>
          }
          label={
            <Presence dwell={false} as="span" contentKey={current.projectId} fill>
              <span className={styles.name}>{projectName(current)}</span>
            </Presence>
          }
          trailing={
            <span className={styles.trailing}>
              <Presence as="span">
                {elsewhere ? (
                  <StatusDot label={intl.formatMessage({ id: "projects.needsYou" })} />
                ) : null}
              </Presence>
              <span className={styles.chevron}>
                <DisclosureCaret open={expanded} turn="down-up" />
              </span>
            </span>
          }
        />
      )}
      <Presence dwell={false}>
        {expanded && surface !== null ? (
          <surface.ProjectList context={context} current={current} />
        ) : null}
      </Presence>
      <SwitcherFailure surface={surfaceState} />
    </section>
  );
}

/**
 * The switcher's one failure line: a project change that failed, the list's module that could not
 * load, or an add the switcher started, while no sheet shows its own. A module that could not load,
 * the add's sheet's included, offers Restart, since in headless WebKit a module that could not load
 * failed again in the same page.
 */
function SwitcherFailure(props: { surface: ChunkState<typeof Surface> }) {
  const failure = useProjectStore((store) => store.failure);
  const sheet = useProjectStore((store) => store.sheet);
  const addFailure = useAddStore((store) => store.failure);
  const { surface } = props;
  return (
    <Presence dwell={false} className={styles.failure}>
      {failure !== null ? (
        <InlineAlert size="caption">
          <FormattedMessage id="projects.failed" values={{ code: failure }} />
        </InlineAlert>
      ) : surface.kind === "failed" ? (
        <ChunkFailure code={surface.code} size="caption" place="inline" />
      ) : sheet === null && addFailure === VIEW_UNAVAILABLE ? (
        <ChunkFailure code={addFailure} size="caption" place="inline" />
      ) : sheet === null && addFailure !== null ? (
        <InlineAlert size="caption">
          <FormattedMessage id="projects.addFailed" values={{ code: addFailure }} />
        </InlineAlert>
      ) : null}
    </Presence>
  );
}

/**
 * Escape closes the open list, as it closes a menu. It listens on the window, since a click leaves
 * no focus on the row in WebKit; a menu or name field handles its own Escape first.
 */
function useEscapeCloses(expanded: boolean) {
  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (useProjectStore.getState().renaming !== null) return;
      event.preventDefault();
      useProjectStore.setState({ expanded: false });
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [expanded]);
}
