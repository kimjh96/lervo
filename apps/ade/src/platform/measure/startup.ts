// What the window waited for while a scene ran (pli_7711032165da671d5ba12a71): r23's room scenes
// that opened the lervo room at once never showed the sidebar's agents in 50 seconds, while the
// scene that opened it 30 seconds in did. The sidebar draws the agents only once their list
// answered, so the report names when the section first showed, when application results came, and
// each failure the session host answered with its code.

import { nextPaint, rounded } from "./page";

/** The sidebar section that lists the selected project's agents, by its `agents.label` name. */
const AGENTS = 'nav section[aria-label="Agents"]';
/** How many answers of each kind are named; later ones only repeat the pattern. */
const ANSWER_LIMIT = 20;
/** The session host's failure answers (session-host-contract). */
const FAILURES = new Set(["request.failed", "core.failed"]);

interface HostMessages {
  onMessage(listener: (message: { kind: string } & Record<string, unknown>) => void): () => void;
}

/** Watches from the scene's start until `stop`, which answers the report's fields. */
export function watchStartup(host: HostMessages): () => Record<string, string> {
  let agentsShownMs: number | null = null;
  let watching = true;
  const results: number[] = [];
  const failures: string[] = [];
  const unsubscribe = host.onMessage((message) => {
    const at = rounded(performance.now());
    if (message.kind === "application.result" && results.length < ANSWER_LIMIT) results.push(at);
    if (FAILURES.has(message.kind) && failures.length < ANSWER_LIMIT)
      failures.push(`${message.kind}:${String(message.code ?? "unknown")}@${at}`);
  });
  void (async () => {
    while (watching && agentsShownMs === null) {
      if (document.querySelector(AGENTS) !== null) agentsShownMs = rounded(performance.now());
      await nextPaint();
    }
  })();
  return () => {
    watching = false;
    unsubscribe();
    return {
      agentsShownMs: agentsShownMs === null ? "absent" : String(agentsShownMs),
      applicationResultsMs: results.length === 0 ? "none" : results.join(" "),
      hostFailures: failures.length === 0 ? "none" : failures.join(" "),
    };
  };
}
