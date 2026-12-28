import type { MessageFormatElement } from "react-intl";

import start from "./generated/en/start.json";

export type Messages = Record<string, MessageFormatElement[]>;

/** English is the only shipped catalog; other locales fall back to it (ADE convention). */
export const defaultLocale = "en";

// The start screen's bundle carries only the messages it shows (ADE performance, "Size"). Each
// lazily loaded view's messages are a chunk of their own, named as `withMessages` names the view;
// `scripts/build-catalog.mjs` writes one compiled catalog for each name used there.
const viewCatalogs = {
  "added-hooks": () => import("./generated/en/added-hooks.json"),
  "agent-profile": () => import("./generated/en/agent-profile.json"),
  "agent-sheets": () => import("./generated/en/agent-sheets.json"),
  attaching: () => import("./generated/en/attaching.json"),
  conversation: () => import("./generated/en/conversation.json"),
  "failed-starts": () => import("./generated/en/failed-starts.json"),
  "first-run": () => import("./generated/en/first-run.json"),
  "footer-notices": () => import("./generated/en/footer-notices.json"),
  "hire-menu": () => import("./generated/en/hire-menu.json"),
  measure: () => import("./generated/en/measure.json"),
  "notice-detail": () => import("./generated/en/notice-detail.json"),
  "project-sheet": () => import("./generated/en/project-sheet.json"),
  "project-switcher": () => import("./generated/en/project-switcher.json"),
  "removal-notes": () => import("./generated/en/removal-notes.json"),
  "start-refusals": () => import("./generated/en/start-refusals.json"),
  "workspace-header": () => import("./generated/en/workspace-header.json"),
} satisfies Record<string, () => Promise<{ default: unknown }>>;

/** A lazily loaded view that has messages of its own. */
export type ViewCatalog = keyof typeof viewCatalogs;

// One record holds every loaded message, and react-intl reads it on each format. A view's messages
// are therefore added in place: nothing renders again, and whatever formats next finds them.
const english: Messages = { ...(start as Messages) };
const catalogs: Readonly<Record<string, Messages>> = { en: english };
const loading = new Map<ViewCatalog, Promise<void>>();

/** The OS locale when a catalog exists for it, otherwise English. */
export function chooseLocale(preferred: readonly string[]): string {
  for (const locale of preferred) {
    const language = locale.split("-")[0];
    if (language !== undefined && language in catalogs) return language;
  }
  return defaultLocale;
}

/** The loaded messages of `locale`: the start screen's, and those of each view loaded since. */
export function messagesFor(locale: string): Messages {
  return catalogs[locale] ?? english;
}

function loadMessages(view: ViewCatalog): Promise<void> {
  let added = loading.get(view);
  if (added === undefined) {
    // A failed load is not kept, so the view's next load imports its messages again.
    added = viewCatalogs[view]().then(
      (catalog) => {
        Object.assign(english, catalog.default as Messages);
      },
      (error: unknown) => {
        loading.delete(view);
        throw error;
      },
    );
    loading.set(view, added);
  }
  return added;
}

/**
 * Loads a lazily loaded view's module together with the view's messages. The module is handed over
 * only once the messages are in, so the view never renders one that is missing.
 */
export function withMessages<Loaded>(
  view: ViewCatalog,
  load: () => Promise<Loaded>,
): Promise<Loaded> {
  return Promise.all([load(), loadMessages(view)]).then(([loaded]) => loaded);
}
