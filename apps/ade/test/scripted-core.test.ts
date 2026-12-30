import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { environment } from "../scripts/scripted-core.mjs";

describe("the environment of a shell the harness opens", () => {
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lervo-inserted-"));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const inserting = (...libraries: string[]) =>
    environment({ DYLD_INSERT_LIBRARIES: libraries.join(":") });

  it("is refused while a library to insert is no file, so no shell ends at its start", () => {
    const there = join(folder, "drive.dylib");
    const missing = join(folder, "moved", "drive.dylib");
    const directory = join(folder, "folder.dylib");
    writeFileSync(there, "");
    mkdirSync(directory);

    expect(() => inserting(missing)).toThrow(missing);
    expect(() => inserting(there, missing)).toThrow(missing);
    expect(() => inserting(directory)).toThrow(directory);
    expect(inserting(there).DYLD_INSERT_LIBRARIES).toBe(there);
    expect(inserting(there, there).DYLD_INSERT_LIBRARIES).toBe(`${there}:${there}`);
  });

  it("asks for no library when none is inserted", () => {
    expect(environment({ LERVO_SESSION_HOST_DIR: folder }).LERVO_SESSION_HOST_DIR).toBe(folder);
  });
});

describe("the scripted core of a script that fails", () => {
  it("ends with the script, and its state directory goes", () => {
    const folder = mkdtempSync(join(tmpdir(), "lervo-failing-"));
    try {
      const core = join(folder, "core");
      const told = join(folder, "told");
      writeFileSync(core, `#!/bin/sh\necho "$$ $2" > "${told}"\n: > "$2/x.sock"\nexec sleep 30\n`, {
        mode: 0o755,
      });
      const script = `
        const { serveScriptedCore } = await import(process.argv[1]);
        await serveScriptedCore(process.argv[2]);
        throw new Error("the script fails");`;
      const starter = new URL("../scripts/scripted-core.mjs", import.meta.url).href;
      const ran = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", script, starter, core],
        {
          encoding: "utf8",
        },
      );
      expect(ran.stderr).toContain("the script fails");

      const [pid, state] = readFileSync(told, "utf8").trim().split(" ");
      expect(existsSync(state ?? "")).toBe(false);
      expect(spawnSync("ps", ["-p", pid ?? ""]).status).toBe(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
