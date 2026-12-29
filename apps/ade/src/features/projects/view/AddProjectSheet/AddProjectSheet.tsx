import { useCallback, useState } from "react";

import { useProjectStore } from "../../model/store";
import { ProjectSheet } from "../ProjectSheet/ProjectSheet";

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
