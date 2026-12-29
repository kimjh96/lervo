import type { ReactNode } from "react";

import { sheetStyles } from "../sheet-form";

/** One labeled field of a sheet. */
export function SheetField(props: { label: ReactNode; children: ReactNode }) {
  return (
    <label className={sheetStyles.label}>
      {props.label}
      {props.children}
    </label>
  );
}
