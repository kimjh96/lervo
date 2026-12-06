import { useCallback, useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { ChevronDownIcon, FolderIcon } from "../../../ui/icons";
import { InlineAlert } from "../../../ui/InlineAlert";
import { Presence } from "../../../ui/Presence";
import { Sheet, SheetField, SheetHeading, sheetStyles } from "../../../ui/Sheet";
import { Waiting } from "../../../ui/Waiting";
import {
  addFromSource,
  chooseLocation,
  clearAddFailure,
  readLocation,
  useAddStore,
} from "../model/add";
import { closeProjectSheet } from "../model/controller";
import { useAddDependencies } from "../model/hooks";
import { folderNameFor, linkName, projectSourceOf } from "../model/sources";
import { useProjectStore } from "../model/store";
import styles from "./AddProjectSheet.module.css";

/** A path as the window shows it: under the home folder, it starts with `~`. */
export function shortPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/u, "~");
}

/** A folder's own name, as the location shows it, such as `Lervo` for `~/Lervo`. */
export function folderOf(path: string): string {
  return path.replace(/\/+$/u, "").split("/").at(-1) ?? path;
}

/**
 * The "Clone Repository" and "New Project" windows (Lervo ADE projects, "Adding a project"): a
 * sheet with one labeled field, the location as a path with a Change button that opens the system
 * folder panel, and Cancel and Clone or Create. Return adds; Escape, Cancel, or a click outside
 * closes. Adding starts no work and selects the project.
 */
function ProjectSheet(props: {
  kind: "clone" | "new";
  /** Closed from outside, such as by an add that succeeded and selected its project. */
  dismissed: boolean;
  /** The closing has ended, so the sheet can unmount. */
  onGone: () => void;
}) {
  const intl = useIntl();
  const dependencies = useAddDependencies();
  const [value, setValue] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const adding = useAddStore((store) => store.adding);
  const failure = useAddStore((store) => store.failure);
  const location = useAddStore((store) => store.location);
  const { kind } = props;
  const { commands } = dependencies;
  const source = kind === "clone" ? projectSourceOf(value) : null;
  const ready =
    adding === null && (kind === "clone" ? source?.kind === "clone" : value.trim().length > 0);
  const folder = kind === "clone" ? linkName(value.trim()) : folderNameFor(value.trim());
  const destination =
    location === null ? null : folder === null ? location : `${location}/${folder}`;

  useEffect(() => {
    clearAddFailure();
    field.current?.focus();
    void readLocation(commands).catch(() => undefined);
  }, [commands]);

  const submit = () => {
    if (!ready) return;
    const added =
      kind === "clone" && source !== null
        ? addFromSource(dependencies, source)
        : addFromSource(dependencies, {
            kind: "new",
            name: [...value.trim()].slice(0, 80).join(""),
          });
    void added;
  };

  return (
    <Sheet
      labelledBy="project-sheet-title"
      dismissed={props.dismissed}
      onClose={closeProjectSheet}
      onGone={props.onGone}
    >
      {(close) => (
        <>
          <SheetHeading
            id="project-sheet-title"
            title={
              /* motion: Overlays: command palette, menus, popovers */
              kind === "clone" ? (
                <FormattedMessage id="projects.sheet.clone.title" />
              ) : (
                <FormattedMessage id="projects.sheet.new.title" />
              )
            }
            subtitle={
              /* motion: Overlays: command palette, menus, popovers */
              kind === "clone" ? (
                <FormattedMessage id="projects.sheet.clone.subtitle" />
              ) : (
                <FormattedMessage id="projects.sheet.new.subtitle" />
              )
            }
          />
          <div>
            <SheetField
              label={
                /* motion: Overlays: command palette, menus, popovers */
                kind === "clone" ? (
                  <FormattedMessage id="projects.sheet.clone.field" />
                ) : (
                  <FormattedMessage id="projects.sheet.new.field" />
                )
              }
            >
              <input
                ref={field}
                className={sheetStyles.input}
                value={value}
                spellCheck={false}
                disabled={adding !== null}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
                }}
              />
            </SheetField>
            {/* The location shows once it is read, opening its space, rather than as an empty
                button that grows when the name arrives (ADE craft rules, 13). It sits under the
                field, in one item of the sheet's column, so it adds no gap before it shows. */}
            <Presence dwell={false} enterOnMount={false}>
              {location === null ? null : (
                <div className={sheetStyles.following}>
                  <LocationField
                    location={location}
                    destination={destination}
                    disabled={adding !== null}
                  />
                </div>
              )}
            </Presence>
          </div>
          <Presence dwell={false} className={sheetStyles.failure}>
            {/* motion: Inline errors */}
            {failure === null ? null : (
              <InlineAlert size="caption">
                <FormattedMessage id="projects.sheet.failed" values={{ code: failure }} />
              </InlineAlert>
            )}
          </Presence>
          <div className={sheetStyles.actions}>
            <Presence as="span">
              {adding === null ? null : (
                <Waiting
                  label={
                    kind === "clone"
                      ? intl.formatMessage({ id: "projects.sheet.clone.adding" })
                      : intl.formatMessage({ id: "projects.sheet.new.adding" })
                  }
                />
              )}
            </Presence>
            <button type="button" className={sheetStyles.secondary} onClick={close}>
              <FormattedMessage id="projects.sheet.cancel" />
            </button>
            <button
              type="button"
              className={sheetStyles.primary}
              disabled={!ready}
              onClick={submit}
            >
              {/* motion: Overlays: command palette, menus, popovers */}
              {kind === "clone" ? (
                <FormattedMessage id="projects.sheet.clone.submit" />
              ) : (
                <FormattedMessage id="projects.sheet.new.submit" />
              )}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

/**
 * Where the project goes: the location's folder name, with the whole path as its tooltip, on a
 * button that opens the system folder panel.
 */
function LocationField(props: { location: string; destination: string | null; disabled: boolean }) {
  const intl = useIntl();
  const dependencies = useAddDependencies();
  return (
    // A group, not a label: the location's control is a button.
    <div className={sheetStyles.label}>
      <FormattedMessage id="projects.sheet.location" />
      <button
        type="button"
        className={styles.where}
        title={props.destination === null ? undefined : shortPath(props.destination)}
        disabled={props.disabled}
        onClick={() =>
          void chooseLocation(
            dependencies,
            intl.formatMessage({ id: "projects.sheet.location.title" }),
          )
        }
      >
        <FolderIcon size="md" />
        <span className={styles.whereName}>{folderOf(props.location)}</span>
        <ChevronDownIcon size="sm" />
      </button>
    </div>
  );
}

/** Shows the window "Add Project" opened, from the switcher or the first run. */
export function AddProjectSheet() {
  const sheet = useProjectStore((store) => store.sheet);
  // The sheet stays while it closes: Cancel, Escape, and an add that succeeds all play its
  // closing before it unmounts (ADE motion, "Overlays: command palette, menus, popovers").
  const [shown, setShown] = useState(sheet);
  if (sheet !== null && sheet !== shown) setShown(sheet);
  const gone = useCallback(() => setShown(null), []);
  // motion: Overlays: command palette, menus, popovers
  return shown === null ? null : (
    <ProjectSheet key={shown} kind={shown} dismissed={sheet === null} onGone={gone} />
  );
}
