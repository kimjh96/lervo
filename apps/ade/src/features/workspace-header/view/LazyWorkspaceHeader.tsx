import { type ComponentProps, useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import type { WorkspaceHeader as Header } from "./WorkspaceHeader";

type HeaderView = typeof Header;

// The header shows only in a workspace, so it loads as its own chunk and the start screen's bundle
// carries none of it (ADE performance, "Size"). The frame loads it right after the first paint,
// with the conversation, so opening a workspace never waits for it.
let loaded: HeaderView | null = null;
let loading: Promise<HeaderView> | null = null;
const load = (): Promise<HeaderView> =>
  (loading ??= withMessages("workspace-header", () => import("./WorkspaceHeader")).then(
    (module) => (loaded = module.WorkspaceHeader),
  ));

/** Loads the header's chunk ahead of the first workspace. */
export function preloadWorkspaceHeader(): void {
  void load();
}

/**
 * The workspace's header, from its chunk. A chunk the frame already loaded renders at once, as the
 * conversation's does, without React.lazy's held-back Suspense reveal.
 */
export function WorkspaceHeader(props: ComponentProps<HeaderView>) {
  const [View, setView] = useState<HeaderView | null>(() => loaded);
  useEffect(() => {
    if (View === null) void load().then((view) => setView(() => view));
  }, [View]);
  // motion: History loads or a workspace reopens
  return View === null ? null : <View {...props} />;
}
