import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { afterAll, describe, it } from "vitest";

import { declaredMotionRule, metMotionRule } from "../lib/eslint-ade-motion-rule.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

ruleTester.run("declared-motion", declaredMotionRule, {
  valid: [
    "const view = <Presence>{failure === null ? null : <Alert />}</Presence>;",
    "const view = <Presence contentKey={state}>{ready ? <A /> : <B />}</Presence>;",
    "const view = <p>{/* motion: Renaming in place */}{editing ? <Field /> : <Name />}</p>;",
    "const view = <p>{label}</p>;",
    "const view = <ul>\n  {/* motion: Finished status */}\n  {status === null ? null : <Dot />}\n</ul>;",
    "const view = <Row trailing={/* motion: Finished status */ status === null ? null : <Dot />} />;",
    "const view = <Pane working={working ? label : null} />;",
    "const view = <Presence>{/* motion: Working status */}{works ? <Dot /> : null}</Presence>;",
    "const view = <LinePresence contentKey={count}>{more ? <A /> : <B />}</LinePresence>;",
    "const view = <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>;",
    "const view = <Presence><div>{/* motion: Changing in place */}{a ? <A /> : null}</div></Presence>;",
  ],
  invalid: [
    {
      // A comment that names a fade cannot stand in for one: the dot still pops (2026-12-04).
      code: "const view = <div>\n  {/* motion: Working status */}\n  {works ? <span /> : null}\n</div>;",
      errors: [{ messageId: "unbuilt" }],
    },
    {
      code: "const view = <b>\n  {/* motion: Coming and going */}\n  {ready ? null : <Remove />}\n</b>;",
      errors: [{ messageId: "unbuilt" }],
    },
    {
      // A key that only remounts one element swaps it in one frame (the image viewer, 2026-12-04).
      code: "const view = <div><img key={image.src} src={image.src} /></div>;",
      errors: [{ messageId: "remounted" }],
    },
    {
      // An element swapped for another in place changes without a decided motion.
      code: "const view = <p>{ready ? <A /> : <B />}</p>;",
      errors: [{ messageId: "undecided" }],
    },
    {
      code: "const view = <Row trailing={status === null ? null : <Dot />} />;",
      errors: [{ messageId: "undecided" }],
    },
    {
      code: "const view = <p>{failure === null ? null : <Alert />}</p>;",
      errors: [{ messageId: "undecided" }],
    },
    { code: "const view = <p>{open && <Menu />}</p>;", errors: [{ messageId: "undecided" }] },
    {
      code: "const view = <>{shown ? <Note /> : undefined}</>;",
      errors: [{ messageId: "undecided" }],
    },
    {
      code: "const view = <p>\n  {/* why it shows */}\n  {open && <Menu />}\n</p>;",
      errors: [{ messageId: "undecided" }],
    },
    {
      // A motion named for a nested branch does not decide the conditional around it.
      code: "const view = <ul>{shown ? <li>{/* motion: Renaming in place */}{a ? <F /> : <N />}</li> : null}</ul>;",
      errors: [{ messageId: "undecided" }],
    },
  ],
});

ruleTester.run("met-motion", metMotionRule, {
  valid: [
    "const fades = motionsOf(layer, { subtree: true });",
    "startMotion(mark, frames, timing);",
  ],
  invalid: [
    { code: "layer?.getAnimations({ subtree: true });", errors: [{ messageId: "unmet" }] },
    { code: "mark.animate(frames, timing);", errors: [{ messageId: "unmet" }] },
  ],
});
