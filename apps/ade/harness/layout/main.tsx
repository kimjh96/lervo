// The layout harness's page (Lervo ADE rooms, "The working line"). It mounts the real working line
// as wide as the window, so a driver can widen the window, press the line, and change what its
// agents do. `scripts/check-layout.mjs` drives it in WebKit through `__layout`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import "../../src/ui/base.css";
import "../../src/app/global.css";
import "../../src/ui/motion.css";
import { backgroundLineOf } from "../../src/features/conversation/model/background-line";
import { type LineAgent, lineShapeOf } from "../../src/features/conversation/model/working-line";
import { WorkingAgents } from "../../src/features/conversation/view/WorkingAgents";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";

/** What each agent does, in the order their turns started; the first leads. */
const DOING: readonly (readonly [name: string, activity: string, group: string])[] = [
  ["Ada", "Thinking", "Thinking"],
  ["Ben", "Read is running", "Read"],
  ["Cleo", "Retrying (2/10)", "Retrying"],
  ["Dev", "Writing a reply", "Writing"],
  ["Eli", "Thinking", "Thinking"],
  ["Fay", "Thinking", "Thinking"],
  ["Gus", "Writing a reply", "Writing"],
  ["Hal", "Waiting", "Waiting"],
];

interface Scene {
  readonly agents: number;
  readonly background?: number;
  /** The second agent does something else. */
  readonly changed?: boolean;
}

function lineOf(scene: Scene): LineAgent[] {
  return DOING.slice(0, scene.agents).map(([name, activity, group], index) => {
    const changes = scene.changed === true && index === 1;
    return {
      agentId: `agt_${name}`,
      name,
      lead: index === 0,
      needsYou: false,
      retrying: group === "Retrying",
      activity: changes ? "Bash is running" : activity,
      group: changes ? "Bash" : group,
      startedAtMs: null,
    };
  });
}

function backgroundOf(count: number) {
  return backgroundLineOf(
    ["Ivy", "Jo", "Kit"].slice(0, count).map((name) => ({
      agentId: `agt_${name}`,
      name,
      working: false,
      background: {
        tasks: [{ id: `task_${name}`, kind: "command", description: "A command", startedAtMs: 1 }],
      },
    })),
  );
}

await withMessages("conversation", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
const root = createRoot(document.getElementById("root")!);

/** Shows a scene at once, as a new report from the session host would. */
function show(scene: Scene): void {
  const agents = lineOf(scene);
  const background = backgroundOf(scene.background ?? 0);
  const shape = lineShapeOf(agents, background !== null);
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div style={{ paddingBlockStart: "75vh" }}>
          {shape === null ? null : (
            <WorkingAgents shape={shape} agents={agents} background={background} />
          )}
        </div>
      </RawIntlProvider>,
    );
  });
}

(globalThis as { __layout?: { show: typeof show } }).__layout = { show };
