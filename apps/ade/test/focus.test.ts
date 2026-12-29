import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The focus check is a plain build script without type declarations.
import {
  checkFocus,
  keyboardRingViolations,
  overlayViolations,
  ringViolations,
  scrollViolations,
} from "../scripts/check-focus.mjs";

describe("the focus check", () => {
  it("finds no violation in the interface", async () => {
    expect(await checkFocus(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("holds an input card's ring for its field to focus that came from the keyboard", () => {
    const file = "packages/ui/src/InputCard/InputCard.module.css";
    const ring = "outline: var(--focus-ring-width) solid var(--color-accent);";
    expect(
      keyboardRingViolations(`.card[data-keyboard-focus]:has(.field:focus) { ${ring} }`, file),
    ).toEqual([]);
    expect(keyboardRingViolations(`.card:has(.field:focus-visible) { ${ring} }`, file)).toEqual([
      `${file}: .card:has(.field:focus-visible) rings the field on a press of the pointer, not only from the keyboard`,
    ]);
    expect(keyboardRingViolations(`.card { gap: 8px; }`, file)).toEqual([
      `${file}: an input card draws no ring for its field`,
    ]);
    // Another stylesheet's container ring, such as a rename field's, is not an input card's.
    expect(
      keyboardRingViolations(`.renaming:has(.input:focus-visible) { ${ring} }`, "src/X.css"),
    ).toEqual([]);
  });

  it("rejects a control a key reaches without a focus ring", () => {
    const source = `
      import styles from "./X.module.css";
      export const X = () => (
        <>
          <button className={styles.chip} onClick={() => { if (a > b) run(); }}>A</button>
          <button className={styles.ringed}>B</button>
          <button className={styles.hidden}>C</button>
          <button className={styles.carried}>E</button>
          <button className={styles.item} tabIndex={-1}>D</button>
          <input className={styles.field} />
        </>
      );
    `;
    const css = `
      .ringed:focus-visible { outline: var(--focus-ring-width) solid var(--color-accent); }
      .hidden:focus { outline: none; }
      .carried:focus-visible { --x-box-shadow: inset 0 0 0 var(--focus-ring-width) red; }
      .row:has(.field:focus-visible) { outline: var(--focus-ring-width) solid var(--color-accent); }
    `;
    expect(ringViolations(source, "x/X.tsx", () => css)).toEqual([
      "x/X.tsx: <button> styled .chip draws no focus ring",
      "x/X.tsx: <button> styled .hidden draws no focus ring",
      // A custom property keeps a value for a var(); it draws no ring itself (pli_13eac43c).
      "x/X.tsx: <button> styled .carried draws no focus ring",
    ]);
  });

  it("rejects a scrolling region that cannot take the focus or draws no ring", () => {
    const css = `
      .code { overflow-x: auto; }
      .list { overflow: auto; }
      .list:focus-visible { outline: var(--focus-ring-width) solid var(--color-accent); }
    `;
    const components = [
      { file: "A.tsx", source: "<pre className={styles.code} />", styles: "styles" },
      {
        file: "B.tsx",
        source: "useScrollFocus(); <div className={styles.list} />",
        styles: "styles",
      },
      {
        file: "C.tsx",
        source: "useScrollSides(); <div className={styles.list} />",
        styles: "styles",
      },
    ];
    expect(scrollViolations(css, "x.css", components)).toEqual([
      "x.css: .code scrolls but draws no focus ring",
      "A.tsx: .code scrolls but cannot take the focus",
    ]);
  });

  it("rejects an overlay that takes the focus and never gives it back", () => {
    const placed = 'import { menuPlacement } from "../placement";\n';
    const menu = 'createPortal(<div role="menu" tabIndex={-1} />, document.body)';
    expect(overlayViolations(`${placed}${menu}`, "Menu.tsx")).toEqual([
      "Menu.tsx: an overlay that takes the focus never gives it back",
    ]);
    expect(overlayViolations(`${placed}useFocusReturn(menu); ${menu}`, "Menu.tsx")).toEqual([]);
    // A menu placed by hand can run past the window, as the hire menu did.
    expect(overlayViolations(`useFocusReturn(menu); ${menu}`, "Menu.tsx")).toEqual([
      "Menu.tsx: a menu places itself without the menu rule that keeps it in the window",
    ]);
  });

  it("rejects a dialog that never takes the focus and a menu that never names its item", () => {
    const dialog = 'useFocusReturn(box); createPortal(<div role="dialog" />, document.body)';
    expect(overlayViolations(dialog, "Dialog.tsx")).toEqual([
      "Dialog.tsx: a dialog never takes the focus as it opens",
    ]);
    const menu =
      'import { menuPlacement } from "../placement";\nuseFocusReturn(box); box.current?.focus(); createPortal(<div role="menu"><b data-active="" /></div>, document.body)';
    expect(overlayViolations(menu, "Menu.tsx")).toEqual([
      "Menu.tsx: a menu never names its chosen item as its active descendant",
    ]);
  });

  it("follows a stylesheet another module passes on", () => {
    const sheet = 'import styles from "./Sheet.module.css";\nexport { styles as sheetStyles };';
    const form =
      'import { Sheet, sheetStyles } from "./Sheet";\nexport const F = () => <input className={sheetStyles.input} />;';
    const css = ".input:focus { outline: none; box-shadow: inset 0 0 0 1px var(--color-accent); }";
    expect(
      ringViolations(
        form,
        "/x/Form.tsx",
        () => css,
        (module: string) => (module === "/x/Sheet" ? sheet : undefined),
      ),
    ).toEqual(["/x/Form.tsx: <input> styled .input draws no focus ring"]);
  });
});
