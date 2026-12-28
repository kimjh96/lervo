import type { ReactNode } from "react";
import { useIntl } from "react-intl";
import { NameField, RowLeading } from "@lervo/ui";

import type { Repository } from "../../../workspaces";
import { renameProject } from "../../model/changes";
import type { ProjectDependencies } from "../../model/controller";
import { projectName } from "../../model/decisions";
import { useProjectStore } from "../../model/store";
import styles from "../ProjectSwitcher/ProjectSwitcher.module.css";

/**
 * A project's name edited in place, in its row (loaded on the first edit, with the change it
 * makes): Return or leaving the field keeps the new name, Escape keeps the old one. An unchanged
 * or empty name changes nothing. Choosing Rename moves the focus by the app, which counts as a
 * press, so the row shows its fill and the caret, and no ring (ADE patterns, "Focus is always
 * visible").
 */
export function RenameField(props: {
  project: Repository;
  leading: ReactNode;
  dependencies: ProjectDependencies;
}) {
  const intl = useIntl();
  return (
    <div className={styles.renaming}>
      <RowLeading>{props.leading}</RowLeading>
      <NameField
        name={projectName(props.project)}
        label={intl.formatMessage({ id: "projects.rename.label" })}
        className={styles.input}
        onDone={(name) => {
          if (name !== null) void renameProject(props.dependencies, props.project.projectId, name);
          else useProjectStore.setState({ renaming: null });
        }}
      />
    </div>
  );
}
