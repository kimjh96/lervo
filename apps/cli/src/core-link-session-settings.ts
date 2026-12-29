// What a decoder's opening says of the settings its session's provider started from (ADR-1076).
import type { CoreLinkHandlers } from "./core-link-handlers.js";

/** Reports that an opening could not say whether its session runs on outdated settings. */
export function reportSettingsUnread(handlers: CoreLinkHandlers, why: string): void {
  handlers.report?.(`session_settings_unread ${why}`);
}

/** Whether the opening's session runs on outdated settings; null when it does not ask. */
export function settingsRead(
  handlers: CoreLinkHandlers,
  request: Readonly<Record<string, unknown>>,
): Promise<boolean> | null {
  if (request.renews !== true || typeof request.sessionId !== "string") return null;
  if (handlers.settingsOutdated === undefined) return null;
  return handlers
    .settingsOutdated(request.provider as string, request.sessionId)
    .catch((error: unknown) => {
      reportSettingsUnread(handlers, (error as NodeJS.ErrnoException).code ?? "unknown");
      return false;
    });
}
