// Whether a window opened now, without taking focus, would be seen (ADE performance,
// "Measurement"; pli_81946501). The real-app check reads a window that opens behind the app in
// front, and WebKit stops a covered window's frames, so on a screen that app fills the check
// measures nothing. This asks macOS before the check spends minutes building: it opens an empty
// window as large as the ADE's, the way a measured shell shows its own, and reads the window's
// occlusion state, which is what WebKit goes by. It guesses from no other window's size.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** How long the empty window may take to be seen; macOS answers within its first event. */
const SEEN_WITHIN_MS = 1_000;
/** How long the question may take in all, the script's own start included. */
const ASK_WITHIN_MS = 15_000;

// macOS delivers an occlusion change as an event of the application, so the script takes and sends
// events as an app does. One that only waited read every window as covered, one on top included.
const PROBE = `
ObjC.import("AppKit");
function run(argv) {
  const [width, height, withinMs] = argv.map(Number);
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  app.finishLaunching;
  const style = $.NSWindowStyleMaskTitled;
  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, width, height), style, $.NSBackingStoreBuffered, false);
  window.releasedWhenClosed = false;
  window.center;
  window.makeKeyAndOrderFront(null);
  const seen = () => (Number(window.occlusionState) & Number($.NSWindowOcclusionStateVisible)) !== 0;
  const end = Date.now() + withinMs;
  while (!seen() && Date.now() < end) {
    const event = app.nextEventMatchingMaskUntilDateInModeDequeue(
      $.NSEventMaskAny, $.NSDate.dateWithTimeIntervalSinceNow(0.05), $.NSDefaultRunLoopMode, true);
    if (!event.isNil()) app.sendEvent(event);
  }
  const answer = seen() ? "seen" : "covered";
  window.close;
  return answer;
}`;

/** Asks macOS, answering what the script printed. */
function askMac({ width, height }) {
  return execFileSync(
    "osascript",
    ["-l", "JavaScript", "-e", PROBE, String(width), String(height), String(SEEN_WITHIN_MS)],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: ASK_WITHIN_MS },
  );
}

/** The size the ADE's window opens at, from the shell's own configuration. */
function shellWindow() {
  const config = join(import.meta.dirname, "../src-tauri/tauri.conf.json");
  const { width, height } = JSON.parse(readFileSync(config, "utf8")).app.windows[0];
  return { width, height };
}

/**
 * `seen` or `covered` as macOS answers for a window opened now, or `unknown` with why when it
 * could not be asked. An unknown answer is never taken for either.
 */
export function windowSeen(ask = askMac) {
  try {
    const answer = ask(shellWindow()).trim();
    if (answer === "seen" || answer === "covered") return { state: answer };
    return { state: "unknown", why: `unexpected answer: ${answer}` };
  } catch (error) {
    return { state: "unknown", why: error instanceof Error ? error.message : String(error) };
  }
}
