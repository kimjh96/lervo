import { expect, it } from "vitest";

import { assertCommandStartBudget } from "../lib/command-start-budget.mjs";

const loads = (path, kind = "import-statement", external = false) => ({ path, kind, external });
const outputs = {
  "start.js": {
    entryPoint: "src/start.ts",
    bytes: 10,
    imports: [
      loads("shared.js"),
      loads("other.js"),
      loads("later.js", "dynamic-import"),
      loads("node:fs", "import-statement", true),
    ],
  },
  "other.js": { bytes: 5, imports: [loads("shared.js"), loads("start.js")] },
  "shared.js": { bytes: 100, imports: [] },
  "later.js": { entryPoint: "src/later.ts", bytes: 10_000, imports: [] },
};

it("counts each file a start loads at once, one time, and none it loads later", () => {
  expect(() => assertCommandStartBudget(outputs, { "src/start.ts": 115 })).not.toThrow();
  expect(() => assertCommandStartBudget(outputs, { "src/start.ts": 114 })).toThrow(
    "src/start.ts loads 115 bytes at once, above its 114-byte bound",
  );
});

it("refuses a bound whose module the build has no file for", () => {
  expect(() => assertCommandStartBudget(outputs, { "src/gone.ts": 1 })).toThrow(
    "no file for src/gone.ts",
  );
});
