// The motion harness's page (ADE motion, "The six motion rules"). It mounts each scene of
// `scenes.tsx` in one place and changes what the place shows on a virtual clock, so a driver can
// read every frame of the change. `scripts/check-motion-rules.mjs` drives it in WebKit through
// `__motion`.
//
// It lives outside `src`, as the catalog does, and reaches the features' internals on purpose: the
// app's own bundle never includes it.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import "../../../src/app/global.css";
import { startMotionsOnTheirFrame } from "@lervo/ui";
import "@lervo/ui/motion.css";
import { useAgentStore } from "../../../src/features/agents";
import { defaultLocale, messagesFor, withMessages } from "../../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../../src/ports/context";
import { hold, tick } from "./clock";
import { read, type Reading, watch } from "./frames";
import { SCENES, SUMMARY } from "./scenes";

/** Adapters that do nothing: the harness sends nothing anywhere. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => quiet });

await withMessages("conversation", () => Promise.resolve());
await withMessages("agent-profile", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
startMotionsOnTheirFrame(document);
const root = createRoot(document.getElementById("root")!);
useAgentStore.setState({ projectId: "prj_motion", agents: [SUMMARY] });

let place: HTMLElement | null = null;
let changes: () => number = () => 0;
const own = (element: HTMLDivElement | null) => {
  if (element === null || element === place) return;
  place = element;
  changes = watch(element);
};

/** Shows a scene's state at once, as a new report from the session host would. */
function show(name: string, state: number): void {
  const scene = SCENES[name];
  if (scene === undefined) throw new Error(`no scene ${name}`);
  scene.set?.(state);
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={ADAPTERS}>
          <div style={{ paddingBlockStart: "40vh", paddingInline: "var(--space-24)" }}>
            <div ref={own} data-place="" style={{ width: scene.width ?? 320 }}>
              {scene.states[state]?.()}
            </div>
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
  hold();
}

(globalThis as { __motion?: unknown }).__motion = {
  scenes: Object.keys(SCENES),
  show,
  /** Holds what a rendering update started where it stands until the next frame moves it. */
  hold,
  /** Moves the animations to `now`, then reads the frame and the elements that joined or left. */
  frame,
  /**
   * Shows a state and reads its first frame in one task, so no rendering update can run between
   * them: a resize observation that lands in such an update would change the first frame, and the
   * verdict on the first paint would then depend on the runner's load (pli_d701569d).
   */
  showFirst(name: string, state: number, now: number, reading: Reading) {
    show(name, state);
    return frame(now, reading);
  },
};

function frame(now: number, reading: Reading) {
  tick(now);
  if (place === null) throw new Error("nothing is shown");
  return { ...read(place, reading), changes: changes() };
}
