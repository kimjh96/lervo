import { useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import type { FirstRunWelcome as Welcome } from "./FirstRunWelcome";

type WelcomeView = typeof Welcome;

// The welcome shows only until the first project is added, so it loads as its own chunk and the
// start screen's bundle carries none of it (ADE performance, "Size"). The frame loads it right
// after the first paint, before the core's lists can say that this is the first run.
let loaded: WelcomeView | null = null;
let loading: Promise<WelcomeView> | null = null;
const load = (): Promise<WelcomeView> =>
  (loading ??= withMessages("first-run", () => import("./FirstRunWelcome")).then(
    (module) => (loaded = module.FirstRunWelcome),
  ));

/** Loads the welcome's chunk ahead of the core's lists. */
export function preloadFirstRunWelcome(): void {
  void load();
}

/**
 * Whether the welcome's chunk is in. `wanted` loads it when the first run comes before the frame's
 * preload did, and the start screen shows nothing until it is in, as it does until the lists
 * arrive, so no other view shows and is then replaced.
 */
export function useFirstRunWelcome(wanted: boolean): boolean {
  const [ready, setReady] = useState(() => loaded !== null);
  useEffect(() => {
    if (!ready && (wanted || loaded !== null)) void load().then(() => setReady(true));
  }, [ready, wanted]);
  return ready;
}

/** The welcome, from its chunk; once `useFirstRunWelcome` is ready it renders at once. */
export function FirstRunWelcome() {
  const [View, setView] = useState<WelcomeView | null>(() => loaded);
  useEffect(() => {
    if (View === null) void load().then((view) => setView(() => view));
  }, [View]);
  // motion: Changing views
  return View === null ? null : <View />;
}
