import { resolve } from "node:path";

import { salvageCiTestLedger } from "./lib/ci-test-ledger-salvage.mjs";

// Usage: ci-test-ledger-salvage.mjs <ledger directory>
// Observation only (ADR-0565): any failure prints one line and still exits 0.
const [directory] = process.argv.slice(2);
try {
  if (!directory) throw new Error("ci_test_ledger_salvage_usage");
  const result = await salvageCiTestLedger({
    root: resolve(import.meta.dirname, "../.."),
    directory: resolve(directory),
  });
  process.stdout.write(result.summary ?? `CI test ledger salvage: ${result.status}\n`);
} catch (error) {
  process.stdout.write(`CI test ledger not salvaged: ${error?.message ?? error}\n`);
}
