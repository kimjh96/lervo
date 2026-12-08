import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// A test that takes one time from the real clock and another from `testNow()` runs on two clocks:
// in the last UTC hour they are an hour apart, and a day's freshness budget resets between them.
it("keeps every test that uses the test clock off the real clock", async () => {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const files = (await readdir(directory)).filter((name) => /\.ts$/u.test(name));
  const users: string[] = [];
  const offenders: string[] = [];
  for (const name of files) {
    const text = await readFile(`${directory}${name}`, "utf8");
    if (!/from "\.\/utc-day-clock\.js"/u.test(text)) continue;
    users.push(name);
    text.split("\n").forEach((line, at) => {
      if (/Date\.now\(\)|new Date\(\)/u.test(line)) offenders.push(`${name}:${at + 1}`);
    });
  }
  expect(users).toContain("freshness-fixture.ts");
  expect(offenders).toEqual([]);
});
