import { FormattedMessage, useIntl } from "react-intl";
import { ChooserField, FolderIcon, sheetStyles } from "@lervo/ui";

import { chooseLocation } from "../../model/add-from-source";
import { useAddDependencies } from "../../model/hooks";
import { shortPath, folderOf } from "../folder-words";

/**
 * Where the project goes: the location's folder name, with the whole path as its tooltip, on a
 * button that opens the system folder panel.
 */
export function LocationField(props: {
  location: string;
  destination: string | null;
  disabled: boolean;
}) {
  const intl = useIntl();
  const dependencies = useAddDependencies();
  return (
    // A group, not a label: the location's control is a button.
    <div className={sheetStyles.label}>
      <FormattedMessage id="projects.sheet.location" />
      <ChooserField
        icon={<FolderIcon size="md" />}
        title={props.destination === null ? undefined : shortPath(props.destination)}
        disabled={props.disabled}
        onChoose={() =>
          void chooseLocation(
            dependencies,
            intl.formatMessage({ id: "projects.sheet.location.title" }),
          )
        }
      >
        {folderOf(props.location)}
      </ChooserField>
    </div>
  );
}
