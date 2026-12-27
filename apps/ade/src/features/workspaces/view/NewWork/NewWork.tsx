import { FormattedMessage, useIntl } from "react-intl";
import { Kbd, ListRow, PlusIcon, Presence } from "@lervo/ui";

import { commandModifier } from "../../../../platform/keyboard";
import { useWorkspaceStore } from "../../model/store";

/** "New work", the one row that starts a conversation, once the lists hold a project. */
export function NewWork() {
  const intl = useIntl();
  const selected = useWorkspaceStore((store) => store.selected);
  const newWork = useWorkspaceStore((store) => store.newWork);
  // Work starts in a project, so "New work" shows once the lists are known to hold one; with none,
  // the start screen offers adding the first (ADE craft rules, 13).
  const hasProject = useWorkspaceStore(
    (store) => (store.loaded || store.cached) && store.repositories.length > 0,
  );
  return (
    <Presence>
      {hasProject ? (
        <ListRow
          current={selected === null}
          onClick={newWork}
          leading={<PlusIcon size="md" />}
          label={<FormattedMessage id="workspaces.new" />}
          trailing={
            <Kbd>
              {intl.formatMessage(
                { id: "keyboard.command" },
                {
                  modifier: commandModifier,
                  key: intl.formatMessage({ id: "workspaces.new.key" }),
                },
              )}
            </Kbd>
          }
        />
      ) : null}
    </Presence>
  );
}
