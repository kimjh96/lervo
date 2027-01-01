import { expect, it } from "vitest";
import { runProviderCliCommand } from "../src/provider-cli-command.js";

it("bounds login-shell lifetime even if it spawns a child", async () => {
  expect(await runProviderCliCommand("/bin/sh", ["-c", "sleep 60 & wait"], 25)).toMatchObject({
    status: "timed_out",
  });
});
it("caps shell and version output and ignores failed commands", async () => {
  expect(
    await runProviderCliCommand(
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(100000))"],
      1000,
    ),
  ).toMatchObject({ status: "failed" });
  expect(
    await runProviderCliCommand(
      "/nonexistent/lervo-shell",
      ["-lc", "command -v codex claude"],
      1000,
    ),
  ).toMatchObject({ status: "failed" });
});
// A startup file may start a program in a session of its own, which no kill of the shell's group ends.
it.each([
  ["has exited", ""],
  ["still runs", "setInterval(() => {}, 1000);"],
])(
  "answers at the limit though such a program holds the output, when the shell %s",
  { timeout: 60_000 },
  async (_shell, stays) => {
    const holdsOutput = `
      const { spawn } = require("node:child_process");
      const held = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], {
        detached: true,
        stdio: ["ignore", "inherit", "ignore"],
      });
      held.unref();
      process.stdout.write(String(held.pid));
      ${stays}`;
    const startedAt = Date.now();
    const result = await runProviderCliCommand(process.execPath, ["-e", holdsOutput], 5_000);
    const waited = Date.now() - startedAt;
    if (result.stdout !== "") process.kill(Number(result.stdout), "SIGKILL");
    expect(result).toMatchObject({ status: "timed_out", stdout: expect.stringMatching(/^\d+$/) });
    expect(waited).toBeLessThan(20_000);
  },
);
