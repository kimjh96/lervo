/**
 * Byte bounds of the terminal hook artifacts. The runtime store, the CLI build and the release
 * manifest read these same values, so a shipped archive and an accepted runtime cannot disagree.
 * The runtime loads schema validators from members beside it, so their bytes are outside the
 * runtime bound (ADR-0857).
 */
export const terminalHookRuntimeMaximumBytes = 8 * 1024 * 1024;
export const terminalHookLauncherMaximumBytes = 16 * 1024;
