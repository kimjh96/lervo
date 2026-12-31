// The motion harness's scene of the window's sidebar (ADE motion, "Space"): it folds and opens beside
// the main area, whose edge stands where the sidebar ends.
import type { ReactNode } from "react";

import { Sidebar } from "../../../src/app/Sidebar/Sidebar";

/** The words the scene shows; a harness has no message catalog. */
const NEW_WORK = "New work";

export const SIDEBAR_SCENES: Record<
  string,
  { readonly width: number; readonly states: readonly (() => ReactNode)[] }
> = {
  // Open, then folded, as when the last project leaves and when one comes back.
  "sidebar-fold": {
    width: 960,
    states: [false, true].map((folded) => () => (
      <div style={{ display: "flex", height: "200px" }}>
        <Sidebar folded={folded}>
          <span>{NEW_WORK}</span>
        </Sidebar>
        <main style={{ flex: 1 }} />
      </div>
    )),
  },
};
