/**
 * Byte bounds of the terminal hook artifacts. The runtime store, the CLI build and the release
 * manifest read these same values, so a shipped archive and an accepted runtime cannot disagree.
 * The runtime bound is 8 MiB plus 256 KiB until the one-file runtime stops carrying the complete
 * schema validator map (about 5.9 MB of it); then it returns to 8 MiB (ADR-0855,
 * pli_b3eb00b88070edd7a7197b3f).
 */
export const terminalHookRuntimeMaximumBytes = 8 * 1024 * 1024 + 256 * 1024;
export const terminalHookLauncherMaximumBytes = 16 * 1024;
