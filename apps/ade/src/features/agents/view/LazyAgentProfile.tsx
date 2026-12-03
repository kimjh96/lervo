import { type ComponentProps, useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import type { AgentProfile as Profile } from "./AgentProfile";

type ProfileView = typeof Profile;

// The profile shows only when the person opens an agent, so it loads as its own chunk and the start
// screen's bundle carries none of it (ADE performance, "Size"). The frame loads it right after the
// first paint, so opening an agent never waits for it.
let loaded: ProfileView | null = null;
let loading: Promise<ProfileView> | null = null;
const load = (): Promise<ProfileView> =>
  (loading ??= withMessages("agent-profile", () => import("./AgentProfile")).then(
    (module) => (loaded = module.AgentProfile),
  ));

/** Loads the profile's chunk ahead of the first agent the person opens. */
export function preloadAgentProfile(): void {
  void load();
}

/**
 * One agent's profile, from its chunk. A chunk the frame already loaded renders at once, as the
 * workspace header's does, without React.lazy's held-back Suspense reveal.
 */
export function AgentProfile(props: ComponentProps<ProfileView>) {
  const [View, setView] = useState<ProfileView | null>(() => loaded);
  useEffect(() => {
    if (View === null) void load().then((view) => setView(() => view));
  }, [View]);
  // motion: Changing views
  return View === null ? null : <View {...props} />;
}
