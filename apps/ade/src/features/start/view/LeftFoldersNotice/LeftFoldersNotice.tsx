import { FormattedMessage } from "react-intl";
import { Button, FileChip, Presence } from "@lervo/ui";

import { useFiles } from "../../../../ports";
import { baseName, folderName } from "../../../conversation";
import { useLeftFolders } from "../../../workspaces";
import styles from "./LeftFoldersNotice.module.css";

/**
 * After a removal left a folder on disk (Lervo ADE sessions, "Retiring a workspace"): one plain
 * sentence that says why, and each folder, which opens in Finder. Lervo never removes such a
 * folder, so the notice offers nothing that would. It stays until the person dismisses it.
 */
export function LeftFoldersNotice() {
  const paths = useLeftFolders((state) => state.paths);
  const dismiss = useLeftFolders((state) => state.dismiss);
  const files = useFiles();
  return (
    <Presence>
      {/* motion: Coming and going */}
      {paths.length === 0 ? null : (
        <div className={styles.notice} role="status">
          <span className={styles.text}>
            <FormattedMessage id="start.leftFolders" values={{ count: paths.length }} />
          </span>
          <Button variant="quiet" onClick={dismiss}>
            <FormattedMessage id="start.leftFolders.dismiss" />
          </Button>
          {/* motion: Changing in place */}
          <Presence className={styles.place} contentKey={paths.join("\n")}>
            <div className={styles.folders}>
              {paths.map((path) => (
                <FileChip
                  key={path}
                  size="message"
                  folder
                  name={baseName(path)}
                  detail={folderName(path)}
                  badge=""
                  path={path}
                  onOpen={() => files.reveal(path)}
                />
              ))}
            </div>
          </Presence>
        </div>
      )}
    </Presence>
  );
}
