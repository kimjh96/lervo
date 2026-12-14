import { useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import { keptNotice, useKeptChanges } from "../../workspaces";
import type { KeptChangesNotice as Notice } from "./KeptChangesNotice";

type NoticeView = typeof Notice;

// The notice shows only after a workspace was removed with its changes, so it loads as its own
// chunk and the start screen's bundle carries none of it (ADE performance, "Size"). The frame loads
// it right after the first paint, so a removal never waits for it.
let loaded: NoticeView | null = null;
let loading: Promise<NoticeView> | null = null;
const load = (): Promise<NoticeView> =>
  (loading ??= withMessages("kept-changes", () => import("./KeptChangesNotice")).then(
    (module) => (loaded = module.KeptChangesNotice),
  ));

/** Loads the notice's chunk ahead of the first removal that keeps changes. */
export function preloadKeptChangesNotice(): void {
  void load();
}

/** The kept-changes notice, from its chunk once the chunk loaded or there is something to say. */
export function KeptChangesNotice() {
  const shown = useKeptChanges((state) => keptNotice(state) !== null);
  const [View, setView] = useState<NoticeView | null>(() => loaded);
  useEffect(() => {
    if (View === null && (shown || loaded !== null))
      void load().then((view) => setView(() => view));
  }, [View, shown]);
  // motion: Coming and going
  return View === null ? null : <View />;
}
