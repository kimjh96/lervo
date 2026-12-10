// The fade clocks page (ADE motion, "Every motion starts on its first frame"; pli_09b363d8): each
// kind of motion the ADE starts, on the real shared components, shown, hidden, and shown again.
// `scripts/check-fade-clocks.mjs` drives it in WebKit through `__fades` on the real clock, with
// each change made inside a long task, and reads each new motion's time on the first frame that
// shows it. The page binds motions to their frames as the app's composition root does.
//
// It lives outside `src`, as the catalog does: the app's own bundle never includes it.
import {
  Presence,
  startMotionsOnTheirFrame,
  useItemFade,
  useItemSpace,
  ViewPresence,
} from "@lervo/ui";
import { useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import "../../src/app/global.css";
import "@lervo/ui/motion.css";
import styles from "./fade-clocks.module.css";

/** What every moving place shows; the check reads motions, not words. */
const WORD = "Lervo";

startMotionsOnTheirFrame(document);

/** A message that arrives live: it fades in and rises as it mounts. */
function Message() {
  const fade = useItemFade<HTMLDivElement>(true);
  return <div ref={fade}>{WORD}</div>;
}

/** A list row that arrives: its space opens as it fades in. */
function Row() {
  const space = useItemSpace<HTMLDivElement>(true, false);
  return <div ref={space}>{WORD}</div>;
}

/**
 * A place whose opacity eases as a transition. It measures itself as it commits, as a layout effect
 * that measures does, so its transition starts inside the change's task.
 */
function Eased({ shown }: { shown: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    place.current?.getBoundingClientRect();
  }, [shown]);
  return (
    <div ref={place} className={styles.eased} data-shown={shown ? "" : undefined}>
      {WORD}
    </div>
  );
}

/** Each scene's place, by whether it shows; each kind of motion is one scene. */
const SCENES: Record<string, (shown: boolean) => React.ReactNode> = {
  presence: (shown) => <Presence>{shown ? <span>{WORD}</span> : null}</Presence>,
  view: (shown) => (
    <ViewPresence view={shown ? "second" : "first"}>
      <div>{WORD}</div>
    </ViewPresence>
  ),
  message: (shown) => (shown ? <Message /> : null),
  row: (shown) => (shown ? <Row /> : null),
  transition: (shown) => <Eased shown={shown} />,
};

const root = createRoot(document.getElementById("root")!);

Object.assign(globalThis, {
  __fades: {
    scenes: Object.keys(SCENES),
    /** Shows a scene's place in a state, committed before this returns. */
    show: (name: string, shown: boolean) => flushSync(() => root.render(SCENES[name]!(shown))),
  },
});
