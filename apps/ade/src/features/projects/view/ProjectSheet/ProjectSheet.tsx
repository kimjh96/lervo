import { useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  InlineAlert,
  Presence,
  Sheet,
  SheetActions,
  SheetButton,
  SheetField,
  SheetHeading,
  sheetStyles,
  TextField,
  Waiting,
} from "@lervo/ui";

import { useAddStore } from "../../model/add";
import { addFromSource, clearAddFailure, readLocation } from "../../model/add-from-source";
import { closeProjectSheet } from "../../model/controller";
import { useAddDependencies } from "../../model/hooks";
import { folderNameFor, linkName, projectSourceOf } from "../../model/sources";
import { LocationField } from "../LocationField/LocationField";

/**
 * The "Clone Repository" and "New Project" windows (Lervo ADE projects, "Adding a project"): a
 * sheet with one labeled field, the location as a path with a Change button that opens the system
 * folder panel, and Cancel and Clone or Create. Return adds; Escape, Cancel, or a click outside
 * closes. Adding starts no work and selects the project.
 */
export function ProjectSheet(props: {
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
              <TextField
                ref={field}
                look="boxed"
                value={value}
                spellCheck={false}
                disabled={adding !== null}
                onChange={setValue}
                onEnter={submit}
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
          <SheetActions>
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
            <SheetButton variant="secondary" onClick={close}>
              <FormattedMessage id="projects.sheet.cancel" />
            </SheetButton>
            <SheetButton variant="primary" disabled={!ready} onClick={submit}>
              {/* motion: Overlays: command palette, menus, popovers */}
              {kind === "clone" ? (
                <FormattedMessage id="projects.sheet.clone.submit" />
              ) : (
                <FormattedMessage id="projects.sheet.new.submit" />
              )}
            </SheetButton>
          </SheetActions>
        </>
      )}
    </Sheet>
  );
}
