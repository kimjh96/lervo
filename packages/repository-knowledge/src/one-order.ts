/**
 * The order of names in what a scan answers and in what an identity is made of. The default
 * collation follows the locale of the process, so a terminal and a background process of one Mac
 * gave the same files two orders, and with them two snapshot IDs.
 */
const names = new Intl.Collator("en");

/** Orders two strings the same way in every process; only equal strings are tied. */
export function inOneOrder(left: string, right: string): number {
  return names.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0);
}
