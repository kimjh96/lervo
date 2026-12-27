import type { ProjectTerminalHooks } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";
import { FileChip } from "@lervo/ui";

import { useFiles } from "../../../../ports";
import { baseName, extension } from "../../../conversation";
import styles from "./AddedHooksNotice.module.css";

type Installed = Extract<ProjectTerminalHooks, { status: "installed" }>;
type NotInstalled = Extract<ProjectTerminalHooks, { status: "not_installed" }>;

/** A file of the project by its path in it, which shows in Finder when pressed. */
function HookFile(props: { root: string; path: string }) {
  const files = useFiles();
  const name = baseName(props.path);
  const folder = props.path.split("/").slice(0, -1).join("/");
  const whole = `${props.root}/${props.path}`;
  return (
    <FileChip
      size="message"
      name={name}
      detail={folder}
      badge={extension(name).toUpperCase()}
      path={whole}
      onOpen={() => files.reveal(whole)}
    />
  );
}

/** The files Lervo changed, the review a provider asks for, and any step after the write that failed. */
export function InstalledDetails(props: { root: string; hooks: Installed }) {
  const { changedPaths, committedPaths, activation, unfinished, backupId } = props.hooks;
  return (
    <div className={styles.details}>
      <div className={styles.files}>
        {changedPaths.map((path) => (
          <HookFile key={path} root={props.root} path={path} />
        ))}
      </div>
      {/* The core writes this sentence, since only it knows what each provider asks. */}
      <p className={styles.line}>{activation.requiredOnce.instruction}</p>
      {/* motion: Fixed parts */}
      {committedPaths.length === 0 || backupId === null ? null : (
        <p className={styles.line}>
          <FormattedMessage id="start.addedHooks.undoCommitted" />
        </p>
      )}
      {unfinished.map(({ code, detail }) => (
        <p key={code} className={styles.line}>
          <FormattedMessage id="start.addedHooks.unfinished" values={{ code, detail }} />
        </p>
      ))}
    </div>
  );
}

/** Why no hook file changed: the files Lervo could not merge, its reason, and what to do next. */
export function NotInstalledDetails(props: { root: string; hooks: NotInstalled }) {
  const { blockers, detail, ownerRelease } = props.hooks;
  const next =
    ownerRelease !== null
      ? "start.addedHooks.nextHeld"
      : blockers.length > 0
        ? "start.addedHooks.nextBlocked"
        : "start.addedHooks.nextRetry";
  return (
    <div className={styles.details}>
      {/* motion: Fixed parts */}
      {blockers.length === 0 ? null : (
        <div className={styles.files}>
          {[...new Set(blockers.map(({ path }) => path))].map((path) => (
            <HookFile key={path} root={props.root} path={path} />
          ))}
        </div>
      )}
      {blockers.map(({ code, path }) => (
        <p key={`${code} ${path}`} className={styles.line}>
          <FormattedMessage id="start.addedHooks.blocked" values={{ path, code }} />
        </p>
      ))}
      {/* motion: Fixed parts */}
      {detail === null ? null : <p className={styles.line}>{detail}</p>}
      <p className={styles.line}>
        <FormattedMessage id={next} />
      </p>
    </div>
  );
}

/** What an undo leaves: the hold, and the files a first commit had already kept. */
export function UndoneDetails(props: { hooks: Installed }) {
  return (
    <div className={styles.details}>
      <p className={styles.line}>
        <FormattedMessage id="start.addedHooks.held" />
      </p>
      {/* motion: Fixed parts */}
      {props.hooks.committedPaths.length === 0 ? null : (
        <p className={styles.line}>
          <FormattedMessage id="start.addedHooks.leftToCommit" />
        </p>
      )}
    </div>
  );
}
