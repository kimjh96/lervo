// What a check page's content security policy refuses, raised as errors of the page. The browser
// reports a refusal after the request that caused it, so a check that ends right after such a
// request would be judged before the report arrives. `refusalsRaised` therefore asks for one thing
// of each kind that is always refused and waits for its report: reports of one kind arrive in the
// order of their requests, so every earlier one has arrived by then (pli_341d730f).
/* global Image */

/** The start of the error a refusal raises. */
export const REFUSED = "content_refused";

/**
 * Addresses no policy of the app's window allows; `.invalid` never resolves (RFC 2606). The first
 * marks the wait's own requests, and the second those of the checks that must fail.
 */
const LAST_ASKED = "https://last-asked.invalid/";
const REFUSED_AT_THE_END = "https://refused-at-the-end.invalid/";

/**
 * A request of each kind the policy reports late, by the directive that refuses it. Each reaches
 * the policy in its own way, so one kind's report says nothing about the other's.
 */
const ASKS = {
  "connect-src": (address) => void fetch(address).catch(() => undefined),
  "img-src": (address) => {
    new Image().src = address;
  },
};
const KINDS = Object.keys(ASKS);

/** Asks the page for `address` once by each kind of request, or by `kind` alone. */
export async function askRefused(page, address, kinds = KINDS) {
  for (const kind of kinds) await page.evaluate(ASKS[kind], address);
}

/** Raises each thing the page's policy refuses as an error of the page, from its load on. */
export const raiseRefusals = (page) =>
  page.addInitScript(
    ([refused, lastAsked]) => {
      globalThis.__lastRefused = [];
      globalThis.addEventListener("securitypolicyviolation", (event) => {
        if (event.blockedURI.startsWith(lastAsked)) {
          globalThis.__lastRefused.push(event.effectiveDirective);
          return;
        }
        globalThis.reportError(
          new Error(`${refused}: ${event.effectiveDirective} ${event.blockedURI}`),
        );
      });
    },
    [REFUSED, LAST_ASKED],
  );

/** Waits until every refusal of what the page has asked for so far is raised. */
export async function refusalsRaised(page) {
  await askRefused(page, LAST_ASKED);
  await page.waitForFunction(
    (kinds) => kinds.every((kind) => globalThis.__lastRefused.includes(kind)),
    KINDS,
  );
}

/**
 * Checks that end on a refused request, which must fail by it: the proof that a refusal at the very
 * end of any other check fails that one.
 */
export const refusedAtTheEnd = Object.fromEntries(
  KINDS.map((kind) => [
    `a check fails by what the policy refuses at its very end, ${kind}`,
    (page) => askRefused(page, REFUSED_AT_THE_END, [kind]),
  ]),
);
