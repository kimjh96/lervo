import { FileChip } from "@lervo/ui";

export function FileChipDemo(props: { size: "tray" | "message"; missing?: boolean }) {
  return (
    <FileChip
      size={props.size}
      name="signups-2026-11.csv"
      detail={props.missing ? "Moved or deleted" : "Desktop"}
      badge="CSV"
      missing={props.missing}
      onOpen={() => undefined}
    />
  );
}
