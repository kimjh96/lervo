import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { normalizeGeneratedText } from "../../lib/generated-text.mjs";

/** A file that only this global setup reads, for ci-test-ledger-reporter.test.mjs. */
const SETUP_ONLY = "scripts/quality/ci-proof-settlements.json";

export default async function setup() {
  const root = resolve(import.meta.dirname, "../../../..");
  normalizeGeneratedText(await readFile(resolve(root, SETUP_ONLY), "utf8"));
}
