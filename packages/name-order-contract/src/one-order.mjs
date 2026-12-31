/**
 * The order of names in what an identity is made of, in what is stored, and in what is generated.
 * The default collation follows the locale of the process, so a terminal and a background process
 * of one Mac gave the same names two orders, and with them two hashes of the same content.
 *
 * The package is JavaScript and has no build: the repository's scripts use it too, and some of them
 * run where nothing is installed or built yet (ADR-1178).
 */
const LOCALE = "en";
const names = new Intl.Collator(LOCALE);
const sameNames = new Intl.Collator(LOCALE, { sensitivity: "accent" });

/**
 * Orders two strings the same way in every process; only equal strings are tied.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
export function inOneOrder(left, right) {
  return names.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0);
}

/**
 * Whether a person reads two names as one: the letter case makes no difference, an accent does.
 * @param {string} left
 * @param {string} right
 * @returns {boolean}
 */
export function isSameName(left, right) {
  return sameNames.compare(left, right) === 0;
}
