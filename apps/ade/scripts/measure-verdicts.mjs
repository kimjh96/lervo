// Which of the interface harness's verdicts fail its run (ADE performance, "Measurement"). Kept
// apart from `measure-webview.mjs`, which opens windows when imported, so a test can judge them.

/**
 * The verdicts that fail the run: a figure over its budget, or one its scenario ran without
 * measuring, since an unmeasured figure is no pass. A scenario left out of the run judges nothing.
 */
export function failedVerdicts(judged, ran) {
  return judged.filter(
    (verdict) => verdict.within === false || (verdict.within === null && ran.has(verdict.scenario)),
  );
}
