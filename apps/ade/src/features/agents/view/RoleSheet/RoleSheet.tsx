import { useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  InlineAlert,
  Presence,
  Sheet,
  SheetActions,
  SheetButton,
  SheetHeading,
  sheetStyles,
  Waiting,
} from "@lervo/ui";

import { useApplicationCommands } from "../../../../ports";
import { changeFailureCode, editRole, removeRole } from "../../model/roles";
import { closeAgentSheet } from "../../model/sheets";
import { useAgentStore } from "../../model/store";
import { RoleFields } from "../RoleFields/RoleFields";
import { type RoleWords, wordsReady } from "../RoleFields/role-words";

/**
 * A project role's sheet (Lervo ADE agents, "Roles"; ADR-0662): its name and what it does, which
 * Save changes for every agent with the role, and "Remove Role", which the core refuses while an
 * agent or open work holds the role. Lervo's own templates have no sheet.
 */
export function RoleSheet(props: { roleId: string; dismissed: boolean; onGone: () => void }) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const projectId = useAgentStore((store) => store.projectId);
  const role = useAgentStore((store) => store.roles.find((item) => item.roleId === props.roleId));
  const [words, setWords] = useState<RoleWords>({
    name: role?.name ?? "",
    description: role?.description ?? "",
  });
  const [busy, setBusy] = useState<"saving" | "removing" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const ready = busy === null && wordsReady(words);
  const change = (kind: "saving" | "removing", run: (projectId: string) => Promise<void>) => {
    if (busy !== null || projectId === null) return;
    setBusy(kind);
    setFailure(null);
    run(projectId)
      .then(closeAgentSheet)
      .catch((error: unknown) => setFailure(changeFailureCode(error)))
      .finally(() => setBusy(null));
  };
  const save = () =>
    ready &&
    change("saving", (project) =>
      editRole(commands, project, props.roleId, {
        name: words.name.trim(),
        description: words.description.trim(),
      }),
    );
  const remove = () => change("removing", (project) => removeRole(commands, project, props.roleId));

  return (
    <Sheet
      labelledBy="role-sheet-title"
      dismissed={props.dismissed}
      onClose={closeAgentSheet}
      onGone={props.onGone}
    >
      {(close) => (
        <>
          <SheetHeading
            id="role-sheet-title"
            title={<FormattedMessage id="agents.sheet.role.title" />}
            subtitle={<FormattedMessage id="agents.sheet.role.subtitle" />}
          />
          <RoleFields words={words} disabled={busy !== null} onChange={setWords} />
          <Presence dwell={false} className={sheetStyles.failure}>
            {/* motion: Inline errors */}
            {failure === null ? null : (
              <InlineAlert size="caption">
                <FormattedMessage id="agents.sheet.role.failed" values={{ code: failure }} />
              </InlineAlert>
            )}
          </Presence>
          <SheetActions>
            <SheetButton variant="secondary" apart disabled={busy !== null} onClick={remove}>
              <FormattedMessage id="agents.sheet.role.remove" />
            </SheetButton>
            <Presence as="span">
              {busy === null ? null : (
                <Waiting
                  label={
                    busy === "saving"
                      ? intl.formatMessage({ id: "agents.sheet.role.saving" })
                      : intl.formatMessage({ id: "agents.sheet.role.removing" })
                  }
                />
              )}
            </Presence>
            <SheetButton variant="secondary" onClick={close}>
              <FormattedMessage id="agents.sheet.cancel" />
            </SheetButton>
            <SheetButton variant="primary" disabled={!ready} onClick={save}>
              <FormattedMessage id="agents.sheet.role.save" />
            </SheetButton>
          </SheetActions>
        </>
      )}
    </Sheet>
  );
}
