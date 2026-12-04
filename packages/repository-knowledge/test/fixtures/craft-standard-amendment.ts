// The owner's amendment of 2026-12-03 (pli_42e64c62), as Lervo held it: rule_63422dba with its
// window-shadow clause rewritten so menus take the menu shadow, and nothing else changed.

/** Synthetic owner words of the same request; no owner chat is quoted in the repository. */
export const OWNER_AMENDMENT_WORDS =
  "In the craft rule, give menus the menu shadow instead of the window shadow.";

export const CRAFT_STANDARD_RULE_ID = "rule_63422dba20862ac6ceb883ae";

export const CRAFT_STANDARD_TITLE =
  "Hold every Lervo ADE surface to one finished, consistent craft standard";

const UNCHANGED_TAIL =
  "never opaque panels outlined with lines; surfaces on the window glass are separated by fill and light, not drawn boxes; a modal blurs what is behind it; controls in one group share one height, corner, and type, with primary and secondary differing only in fill; actions are named, never guessed from one field; locations show the folder name and change through the system folder panel, never as truncated path text; menus hang directly under the control that opened them, aligned and as wide; windows sit centered; nothing appears and then moves because data arrived later; and every overlay keeps its motion visible as the motion policy says. Write these as rules in the ADE design system and check every change against them in the real app, frame by frame, in light and dark.";

const OPENING =
  "Hold every Lervo ADE surface to one finished, consistent craft standard, not only menus and dialogs: floating surfaces are glass";

/** rule_63422dba's statement as stored. */
export const CRAFT_STANDARD_STATEMENT = `${OPENING} (the floating tint over a backdrop blur, the window-edge light, the window shadow), ${UNCHANGED_TAIL}`;

/** The window-shadow clause before and after the owner's amendment. */
export const SHADOW_CLAUSE_BEFORE = `${OPENING} (the floating tint over a backdrop blur, the window-edge light, the window shadow), never opaque panels outlined with lines`;
export const SHADOW_CLAUSE_AFTER = `${OPENING} (the floating tint over a backdrop blur, the window-edge light, and a shadow: the short menu shadow for menus, popovers, lists, and floating buttons hung from a control; the window shadow for dialogs, sheets, the image viewer, and the reply card), never opaque panels outlined with lines`;

/** The amended statement Lervo held as `kcap_76490153` with `owner_words_unmatched`. */
export const AMENDED_STATEMENT = `${OPENING} (the floating tint over a backdrop blur, the window-edge light, and a shadow: the short menu shadow for menus, popovers, lists, and floating buttons hung from a control; the window shadow for dialogs, sheets, the image viewer, and the reply card), ${UNCHANGED_TAIL}`;

/** The same amendment that also moves windows, which the owner's words do not say. */
export const OVERREACHING_STATEMENT = AMENDED_STATEMENT.replace(
  "windows sit centered;",
  "windows open at the top of the screen;",
);

/** rule_63422dba as the rule folder and the store keep it. */
export const CRAFT_STANDARD_RULE_FILE = [
  "---",
  "lervo:",
  "  durableInstruction:",
  "    schemaVersion: 1",
  `    ruleId: ${CRAFT_STANDARD_RULE_ID}`,
  "    authority: explicit_user",
  "    operation: add",
  "    risk: low",
  "    classification:",
  "      - additive-rule",
  "      - explicit-user-directive",
  "      - no-catalog-conflict",
  "      - repository-scope",
  "---",
  "",
  `# ${CRAFT_STANDARD_TITLE}`,
  "",
  CRAFT_STANDARD_STATEMENT,
  "",
].join("\n");
