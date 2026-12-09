// The popovers harness's page (ADE motion, "Overlays: command palette, menus, popovers"; pli_69a07685).
// It mounts the window's frame with a sidebar that scrolls and holds a real `PopoverMenu` control and
// a real `Popover` opener among its rows, and the real virtualized conversation whose dock holds the
// real `StatusLine` in the working line's place, inert and faded while the view is away from the
// live end as `ConversationPane` makes it. `scripts/check-popovers.mjs` drives it in WebKit through
// `__popovers` and reads every frame while something scrolls: a surface must never stand whole where
// its opener was.
//
// It lives outside `src`, as the catalog does, and reaches the features' internals on purpose: the
// app's own bundle never includes it.
import type { AgentSummary, ConversationItem } from "@lervo/session-host-contract";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import { Button, Popover, PopoverMenu, usePopover } from "@lervo/ui";
import "../../src/app/global.css";
import "@lervo/ui/motion.css";
import frame from "../../src/app/Frame.module.css";
import { useAgentStore } from "../../src/features/agents";
import type { LineAgent } from "../../src/features/conversation/model/working-line";
import { useConversationStore } from "../../src/features/conversation/model/store";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import pane from "../../src/features/conversation/view/ConversationPane.module.css";
import { StatusLine } from "../../src/features/conversation/view/StatusLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";

const TEAM = ["Yuna", "Haru", "Eren"] as const;

const SUMMARY = {
  roleId: "core-engineer",
  roleName: "Core Engineer",
  status: "active",
  origin: "team",
  revision: 1,
  mark: null,
} as unknown as AgentSummary;

/** The agents at work on the line, so it opens its list. */
const WORKING: LineAgent[] = TEAM.map((name) => ({
  agentId: `agt_${name}`,
  name,
  lead: name === "Yuna",
  needsYou: false,
  retrying: false,
  activity: "Writing a reply",
  startedAtMs: Date.now() - 120_000,
}));

/** A conversation far taller than the window: the owner's messages and the agent's replies. */
const ITEMS: ConversationItem[] = Array.from({ length: 80 }, (_, index) => ({
  kind: index % 2 === 0 ? "user_message" : "agent_message",
  itemId: `item_${index}`,
  createdAtMs: index,
  state: "complete",
  text: `Message ${index} reads the logs and names what failed. `.repeat(1 + (index % 5)),
}));

/** The harness's own words, which no person reads in the app. */
const WORDS = {
  addProject: "Add Project",
  openFolder: "Open Folder",
  clone: "Clone Repository",
  newProject: "New Project",
  mira: "@Mira",
  took: "Mira took the audit.",
  project: (index: number) => `Project ${String(index)}`,
};

/** Adapters that do nothing: the harness sends nothing anywhere. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => quiet });
const nothing = () => undefined;
/** The conversation the tool lines belong to; one object, so its opened lines persist. */
const CONVERSATION = {};

/** A row of the sidebar's long list. */
const Row = (props: { index: number }) => (
  <p style={{ margin: 0, padding: "var(--space-8) var(--space-12)" }}>
    {WORDS.project(props.index)}
  </p>
);

/** The sidebar: rows that scroll, a menu's control and a popover's opener among them. */
function Sidebar() {
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const control = useRef<HTMLSpanElement>(null);
  const opener = useRef<HTMLSpanElement>(null);
  const popover = usePopover(open);
  return (
    <nav className={frame.sidebar} data-sidebar="" style={{ overflowY: "auto" }}>
      {Array.from({ length: 12 }, (_, index) => (
        <Row key={`before_${index}`} index={index} />
      ))}
      <span
        ref={control}
        data-menu-control=""
        style={{ display: "block", padding: "0 var(--space-12)" }}
      >
        <Button variant="secondary" onClick={() => setMenuAt(control.current)}>
          {WORDS.addProject}
        </Button>
      </span>
      {menuAt === null ? null : (
        <PopoverMenu
          control={menuAt}
          label={WORDS.addProject}
          items={[
            { text: WORDS.openFolder, run: nothing },
            { text: WORDS.clone, run: nothing },
            { text: WORDS.newProject, run: nothing },
          ]}
          onClose={() => setMenuAt(null)}
        />
      )}
      <span
        ref={opener}
        data-popover-opener=""
        style={{ display: "block", padding: "var(--space-8) var(--space-12)" }}
      >
        <Button
          variant="secondary"
          onClick={() => {
            if (opener.current !== null) popover.hang(opener.current);
            setOpen((shown) => !shown);
          }}
        >
          {WORDS.mira}
        </Button>
      </span>
      <Popover
        popover={popover}
        opener={opener}
        onDismiss={() => setOpen(false)}
        onAway={() => setOpen(false)}
        role="tooltip"
      >
        <p style={{ margin: 0, padding: "var(--space-8) var(--space-12)" }}>{WORDS.took}</p>
      </Popover>
      {Array.from({ length: 40 }, (_, index) => (
        <Row key={`after_${index}`} index={12 + index} />
      ))}
    </nav>
  );
}

/**
 * The dock as the conversation pane fills it: the working line, inert and faded while the view is
 * away from the live end (`ConversationPane`'s working line, without the questions it leaves out).
 */
const dock = (live: boolean) => (
  <div className={pane.working} data-working-line="" inert={!live}>
    <StatusLine agents={WORKING} background={null} pause={null} />
  </div>
);

await withMessages("conversation", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
useAgentStore.setState({
  projectId: "prj_popovers",
  agents: TEAM.map((name) => ({ ...SUMMARY, agentId: `agt_${name}`, displayName: name })),
});
const root = createRoot(document.getElementById("root")!);
document.documentElement.dataset.material = "opaque";

/** Shows the window in `theme`, its conversation placed at the live end. */
function show(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  useConversationStore.setState({
    sessionId: "ses_popovers",
    window: { items: ITEMS, hasEarlier: false, hasLater: false },
    arrived: new Set(),
    grownAt: {},
  });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={ADAPTERS}>
          <div className={frame.frame}>
            <Sidebar />
            <main className={frame.content}>
              <div className={pane.pane}>
                <ToolLinesProvider conversation={CONVERSATION}>
                  <Conversation
                    onLoadEarlier={nothing}
                    onLoadLater={nothing}
                    onJumpToLatest={nothing}
                    dock={dock}
                  />
                </ToolLinesProvider>
              </div>
            </main>
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

/** An element's painted opacity: its own times its ancestors', 0 when hidden. */
function seen(element: Element): number {
  if (getComputedStyle(element).visibility === "hidden") return 0;
  let opacity = 1;
  for (let box: Element | null = element; box !== null; box = box.parentElement)
    opacity *= Number(getComputedStyle(box).opacity);
  return opacity;
}

/** Each surface this page shows, found from its opener: the line's list, the popover, the menu. */
const SURFACES = {
  line: {
    opener: "[data-working-line] [aria-controls]",
    surface: (opener: Element) => document.getElementById(opener.getAttribute("aria-controls")!),
  },
  popover: {
    opener: "[data-popover-opener]",
    surface: () => document.querySelector('[role="tooltip"]'),
  },
  menu: { opener: "[data-menu-control]", surface: () => document.querySelector('[role="menu"]') },
} as const;

type Surface = keyof typeof SURFACES;

/**
 * One frame of a surface and its opener: where the surface's top-left stands from its opener's,
 * how much of it shows, whether it is on its way out, whether the opener is inert or holds the
 * focus, how far the sidebar is scrolled, and how far the conversation stands above its live end
 * and whether it follows it, so a list that never closed says whether the conversation moved.
 */
function frameOf(name: Surface) {
  const control = document.querySelector(SURFACES[name].opener);
  if (control === null) throw new Error(`no ${name} opener`);
  const shown = SURFACES[name].surface(control);
  const from = control.getBoundingClientRect();
  const inert = control.closest("[inert]") !== null;
  const focused = control.contains(document.activeElement);
  const scrolled = Math.round(document.querySelector("[data-sidebar]")!.scrollTop * 100) / 100;
  const log = document.querySelector('[role="log"]')!;
  const below = Math.round(log.scrollHeight - log.scrollTop - log.clientHeight);
  const around = { inert, focused, scrolled, below, live: log.hasAttribute("data-live") };
  if (shown === null) return { shows: false, opacity: 0, leaving: true, dx: 0, dy: 0, ...around };
  const box = shown.getBoundingClientRect();
  return {
    shows: true,
    opacity: Math.round(seen(shown) * 1000) / 1000,
    // A menu says it closes; a popover's layer leaves.
    leaving: shown.hasAttribute("data-closing") || shown.closest("[data-leaving]") !== null,
    dx: Math.round((box.left - from.left) * 100) / 100,
    dy: Math.round((box.top - from.top) * 100) / 100,
    ...around,
  };
}

/**
 * What holds the focus: nothing, the opener, the surface, or another element by its tag and role,
 * so a focus that never came back says whether the closing surface still held it or it went
 * elsewhere.
 */
function holderOf(name: Surface): string {
  const focused = document.activeElement;
  if (focused === null || focused === document.body) return "nothing";
  const control = document.querySelector(SURFACES[name].opener);
  if (control?.contains(focused) === true) return "the opener";
  const shown = control === null ? null : SURFACES[name].surface(control);
  if (shown?.contains(focused) === true) return "the surface";
  const role = focused.getAttribute("role");
  return `a ${focused.tagName.toLowerCase()}${role === null ? "" : ` with role ${role}`}`;
}

let recording: { name: Surface; frames: unknown[]; handle: number } | null = null;
/** When the record started, and each wheel event that reached the page while it ran, and where. */
let startedAt = 0;
let wheels: { t: number; on: string }[] = [];
/**
 * A timer's reading every 25 ms while the record runs: when it ran and where the document's
 * animation clock stood, which moves only when the page renders. Frames that stop while these run
 * on say the page stopped rendering, not that the record stopped asking.
 */
let ticks: { t: number; timeline: number }[] = [];
let ticker = 0;
const onWheel = (event: Event) => {
  const target = event.target instanceof Element ? event.target : null;
  const on =
    target?.closest('[role="log"]') != null
      ? "the conversation"
      : target?.closest("[data-sidebar]") != null
        ? "the sidebar"
        : (target?.tagName.toLowerCase() ?? "the page");
  wheels.push({ t: Math.round(performance.now()), on });
};

(globalThis as { __popovers?: unknown }).__popovers = {
  show,
  /** Reads `name` every frame until `stop`. */
  record(name: Surface) {
    const frames: unknown[] = [];
    startedAt = Math.round(performance.now());
    wheels = [];
    ticks = [];
    ticker = window.setInterval(() => {
      const timeline = Math.round(Number(document.timeline.currentTime ?? 0));
      ticks.push({ t: Math.round(performance.now()), timeline });
    }, 25);
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    const each = () => {
      if (recording === null) return;
      frames.push({ t: Math.round(performance.now()), ...frameOf(name) });
      recording.handle = requestAnimationFrame(each);
    };
    recording = { name, frames, handle: requestAnimationFrame(each) };
  },
  /**
   * Ends the record: its frames, when it started and stopped, the wheels it heard, the timer's
   * readings of the animation clock, and the surface as it stands at the stop, which a frame that
   * never painted would not show, with what holds the focus then.
   */
  stop() {
    const done = recording;
    recording = null;
    window.removeEventListener("wheel", onWheel, { capture: true });
    window.clearInterval(ticker);
    if (done !== null) cancelAnimationFrame(done.handle);
    const stoppedAt = Math.round(performance.now());
    const end = done === null ? null : { ...frameOf(done.name), holder: holderOf(done.name) };
    return { frames: done?.frames ?? [], startedAt, stoppedAt, wheels, ticks, end };
  },
  read: frameOf,
};
