// Draws the page's lines as the app does. The app's WebKit, the one of macOS, rounds a line's
// height down to a whole pixel; the WebKit that Playwright ships draws the fraction. A page of
// replies differs by over 100 px between the two, so a check of heights or of a scroll here would
// judge a list that no reader sees (pli_9713a311).

/**
 * The share of the type size that a line takes, as inherited. A rounded height is a length, and an
 * element with a type size of its own would inherit that length instead of its own share.
 */
const SHARE = "--harness-line-share";
const ROUNDED = `round(down, var(${SHARE}) * 1em, 1px)`;

/** Rounds every line height that the loaded style sheets give down to a whole pixel. */
export function drawLinesAsTheApp(sheets: StyleSheetList): void {
  for (const sheet of sheets) roundLines(sheet.cssRules);
}

function roundLines(rules: CSSRuleList): void {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      const share = rule.style.getPropertyValue("line-height");
      if (share.startsWith("var(")) rule.style.setProperty(SHARE, share);
      const sized = share === "" && rule.style.getPropertyValue("font-size").startsWith("var(");
      if (share.startsWith("var(") || sized) rule.style.setProperty("line-height", ROUNDED);
    }
    if ("cssRules" in rule) roundLines(rule.cssRules as CSSRuleList);
  }
}
