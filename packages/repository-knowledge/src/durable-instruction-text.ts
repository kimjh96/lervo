/** The text a canonical owner rule can hold, and the reason a text that does not fit is given. */

export const MAXIMUM_RULE_TITLE_BYTES = 160;
export const MAXIMUM_RULE_STATEMENT_BYTES = 2_000;
export const MAXIMUM_RULE_EXCEPTION_BYTES = 512;

/** The rule has a title and a statement, and one of its texts is too long or not laid out as one. */
export const RULE_TEXT_INVALID = "rule_text_invalid";

const fits = (value: string, maximumBytes: number): boolean =>
  value.length > 0 && value.trim() === value && Buffer.byteLength(value) <= maximumBytes;

export function ruleTextFits(rule: {
  title: string;
  statement: string;
  exceptions: readonly string[];
}): boolean {
  return (
    fits(rule.title, MAXIMUM_RULE_TITLE_BYTES) &&
    !/[\r\n]/u.test(rule.title) &&
    fits(rule.statement, MAXIMUM_RULE_STATEMENT_BYTES) &&
    rule.exceptions.every((item) => fits(item, MAXIMUM_RULE_EXCEPTION_BYTES))
  );
}
