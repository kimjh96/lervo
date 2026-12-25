// A check page reads motion on the app's clock only if it binds that clock as the app's window
// does (src/main.tsx). Script motion from `@lervo/ui` holds to its first frame on its own, but a
// page that never binds `startMotionsOnTheirFrame` starts its stylesheet motions at their task's
// time, so a leaving layer's fade ended before its space closed and the layout check failed on a
// loaded runner (#1656).
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const HARNESS = join(__dirname, "..", "harness");
const LOADS_MOTION = 'import "@lervo/ui/motion.css";';
const BINDS_CLOCK = "startMotionsOnTheirFrame(document);";

const entries = readdirSync(HARNESS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(HARNESS, entry.name, "main.tsx"))
  .filter((path) => existsSync(path) && readFileSync(path, "utf8").includes(LOADS_MOTION));

describe("check pages", () => {
  it("finds the pages that load the shared motion", () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(entries)("%s starts its stylesheet motions on their frame", (path) => {
    expect(readFileSync(path, "utf8")).toContain(BINDS_CLOCK);
  });
});
