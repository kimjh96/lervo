// The layout harness's wait in steps (ADE design patterns, "Waiting"). It mounts a workspace
// removal's wait as the header lays it out, stopping the session first, and moves it to removing
// the workspace after `stepMs`, so `scripts/layout-waits.mjs` reads in every frame whether the first
// step's words still stand once that step has ended (pli_9dcff51a).
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider, useIntl } from "react-intl";
import { Presence, Waiting } from "@lervo/ui";

function WaitSteps(props: { stepMs: number }) {
  const intl = useIntl();
  const [stopping, setStopping] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setStopping(false), props.stepMs);
    return () => clearTimeout(timer);
  }, [props.stepMs]);
  const first = intl.formatMessage({ id: "workspace.retire.stopping" });
  const label = stopping ? first : intl.formatMessage({ id: "workspace.retire.removing" });
  return (
    <div data-wait-scene="" data-first-step={first} style={{ width: "480px" }}>
      {stopping ? null : <div data-ended="" />}
      <Presence as="span" contentKey="waiting" justify="end">
        <Waiting label={label} justify="end" />
      </Presence>
    </div>
  );
}

/** Mounts a removal whose first step, under way at the mount, ends after `stepMs`. */
export function waitSteps(root: Root, intl: IntlShape, stepMs: number) {
  flushSync(() => root.render(null));
  flushSync(() =>
    root.render(
      <RawIntlProvider value={intl}>
        <WaitSteps stepMs={stepMs} />
      </RawIntlProvider>,
    ),
  );
}
