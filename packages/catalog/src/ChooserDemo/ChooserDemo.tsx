import { useState } from "react";
import { ChooserField, FolderIcon } from "@lervo/ui";

/** A folder chosen in the platform's panel; here a press moves to the next one. */
export function ChooserDemo(props: { folder: string; disabled?: boolean }) {
  const [folder, setFolder] = useState(props.folder);
  return (
    <span style={{ display: "flex", flexDirection: "column", width: "var(--layout-panel-width)" }}>
      <ChooserField
        icon={<FolderIcon size="md" />}
        title={`~/Lervo/${folder}`}
        disabled={props.disabled}
        onChoose={() => setFolder(folder === "Lervo" ? "Projects" : "Lervo")}
      >
        {folder}
      </ChooserField>
    </span>
  );
}
