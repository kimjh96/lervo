# Lervo ADE quality requirements

Status: `proposed`
As of: 2026-11-22

This part of the [Lervo ADE convention](../ade-convention.md) covers the quality areas around the requirements the owner named.

The owner named the core, structure, performance, cloud readiness, localization, and providers, and asked that the requirements around them be covered as well. These rules apply with the same weight.

## Reliability and data integrity

- A UI crash never affects a session. A session host crash ends only its own processes. A supervisor restarts the session host, and conversations recover from the provider transcript.
- No user input is lost. The composer keeps its draft and the images added to it across reloads and restarts, and a reply on its way is stored with its images until the agent has it. An image that could not be kept is said to be gone, never dropped quietly.
- Every state the ADE needs can be rebuilt from canonical sources. Presentation state is only a cache.
- Failures carry typed codes from end to end. The UI never shows a raw stack trace.

## Security

- The local channel accepts only the owning OS user, through owner-only socket permissions and a token issued at each start.
- The webview loads only bundled code. A strict content security policy forbids remote scripts and `eval`. An image comes from the bundle, a `data:` address, or a `blob:` address, which only the app's own scripts can make. A check page served `guarded` (`apps/ade/scripts/harness-page.mjs`) is held to the same policy, read from the shell's configuration, and fails on anything it refuses. The browser reports a refusal after the request that caused it, so a check on such a page ends with `refusalsRaised` (`apps/ade/scripts/page-refusals.mjs`), which waits for those reports. `apps/ade/scripts/check-questions.mjs` and `apps/ade/scripts/check-built-app.mjs` do so after each of their checks. Each feature gets only the Tauri capabilities it needs.
- The UI cannot start processes. It asks the session host, which accepts only launch descriptors that Lervo prepared.
- Each receiving boundary validates every protocol message against its schema.
- Updates are signed. Installation verifies the signature before it replaces anything.
- Dependencies pass `cargo deny` and the repository's dependency checks. Each release includes the SBOM that Lervo already generates.

## Privacy

- The ADE sends no telemetry. Diagnostics stay on the host.
- Logs and events hold no prompt text, tool input, tool output, credentials, or absolute paths, as Lervo's event rules require.

## Accessibility

- Every action is reachable from the keyboard, and a command palette lists all of them.
- Interactive elements are native controls with accessible names. Focus moves predictably when panes open and close.
- Text meets WCAG AA contrast in both themes. The UI follows the OS settings for reduced motion, reduced transparency, increased contrast, and text size.
- Color never carries status alone. Each status dot has a text equivalent.

## Compatibility and updates

- The protocol negotiates its version during the handshake. A UI and a session host one minor version apart still work together.
- Settings and on-disk indexes carry schema versions and migrate forward. A failed migration keeps the old data and rebuilds the projection.
- The adapter detects the provider CLI version at launch and maps it to capabilities. An unknown version runs without the native conversation, which the ADE then does not offer ([ADR-0617](../../decisions/execution/applications/0617-offer-only-claudes-native-conversation-in-the-ade-for-now.md)).
- The ADE follows Lervo's install and rollback rules for the Lervo CLI it depends on.

## Cross-host parity

- The ADE behaves identically on macOS, Linux, and WSL. Platform differences, such as paths, line endings, and shells, stay inside platform adapters.
- A conflict between hosts is resolved through coordination, never by limiting a feature to one host.

## Observability

- The session host and the UI write structured, leveled logs with a size limit and rotation.
- A diagnostics view shows the live counters that the performance harness measures. `lervo doctor` reports the ADE's health.

## Testing

- Each layer has unit tests for its own decisions. Domain tests need no OS mocks.
- A Rust crate keeps its tests in its `tests/` folder. A test of the public surface is a file there, which Cargo builds as a crate of its own. A test of private code sits under `tests/unit/`, at the path its module has below `src/` or `examples/`, and the module names it: `#[cfg(test)] #[path = "../../tests/unit/family/provider.rs"] mod tests;`. It stays a child of the module it tests, so nothing becomes `pub` for it, and Cargo builds no separate crate from the subfolder. `cargo test` runs an example's tests only when the crate's `Cargo.toml` sets `test = true` for that example. Many older modules still hold their tests in `src/`; they move apart from other work.
- The protocol has contract tests in which Rust and TypeScript encode and decode the same fixtures.
- Provider adapters pass the common contract suite.
- An end-to-end smoke test starts work from an instruction on each host type.
- `pnpm --filter @lervo/ade run test:layout` checks in a headless WebKit what only a real layout shows: the working line unfolds when the window widens, its opened list stays open while an activity changes, one list is open at a time, and its row keeps one height. Its last script opens the built app itself, with no session host and under the window's own content security policy, and checks that the sidebar's footer says so and that the notice and its sentence are seen: no style hides them, and every box around them holds them whole. A browser calls text visible in a place of no height too. `test:questions` checks there the reply card: its questions, its sending, and the images and files it keeps. `test:conversation` checks there that a conversation of thousands of messages, in the window's real height chain, keeps the header at the top, scrolls inside the window, and keeps the reply card in the window taking typing, in light and dark. `test:live-end` checks there what comes to the newest rows of such a conversation, or late between them: only what it should move moves, and the view stays at the end or where the reader left it. `test:reading` checks there what a reader's own scrolling meets in such a conversation: no row goes back up as earlier pages land, and the live end is left or kept as the reader chose. The "ADE layout", "ADE questions", "ADE conversation", "ADE live-end", and "ADE reading" jobs run them on each pull request that changes the ADE, and the "ADE motion" job runs `test:motion`, the status line and motion rules checks, beside them. All six run each of their check scripts through `scripts/run-checks.mjs`, which keeps going after one fails and names every script that failed: a `&&` chain stopped at the first, and one failure on `main` hid another behind it from #1421 until #1548. A long check stands in its suite as two halves, `--part=1/2` and `--part=2/2`: `scripts/check-part.mjs` deals its scenes out in turn, so every scene is in one half, and the run says how many it plays. On a person's machine the halves run one after the other; a CI job adds `--at-once=2` and runs them beside each other. No check names a width in pixels, because fonts differ between machines.
- The soak test and the performance harness guard against leaks and regressions.
