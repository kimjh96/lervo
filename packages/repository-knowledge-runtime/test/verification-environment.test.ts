import { messageText } from "@lervo/message-catalog";
import { expect, it, vi } from "vitest";

import type { LoginShellFailure } from "../src/provider-cli-detection.js";
import { verificationEnvironment } from "../src/verification-environment.js";

const detected =
  (
    path: string,
    failure: LoginShellFailure | null = null,
    interactiveFailure: LoginShellFailure | null = failure,
  ) =>
  async () => ({
    paths: { codex: [], claude: [] },
    environment: { HOME: "/home/owner", SHELL: "/bin/zsh", PATH: path },
    failure,
    interactiveLogin: interactiveFailure === null,
    interactiveFailure,
  });

it("runs verification with the owner's login-shell PATH, so a suite finds pnpm", async () => {
  const environment = await verificationEnvironment(detected("/opt/homebrew/bin:/usr/bin:/bin"));
  expect(environment.PATH).toBe("/opt/homebrew/bin:/usr/bin:/bin");
});

it("keeps the service PATH when the login-shell lookup fails", async () => {
  const environment = await verificationEnvironment(detected("/ignored", "login_shell_failed"));
  expect(environment.PATH).toBe(process.env.PATH);
  const thrown = await verificationEnvironment(async () => {
    throw new Error("no shell");
  });
  expect(thrown.PATH).toBe(process.env.PATH);
});

it("reports a PATH that may lack a suite's tool, with the code of the shell's failure", async () => {
  const report = vi.fn();
  await verificationEnvironment(detected("/owner/bin"), undefined, report);
  expect(report).not.toHaveBeenCalled();
  await verificationEnvironment(
    detected("/usr/bin", null, "login_shell_timed_out"),
    undefined,
    report,
  );
  await verificationEnvironment(detected("/ignored", "login_shell_failed"), undefined, report);
  expect(report.mock.calls).toEqual([
    [
      messageText("verification.pathIncomplete", {
        reason: "login_shell_timed_out",
        source: "login",
      }),
    ],
    [
      messageText("verification.pathIncomplete", {
        reason: "login_shell_failed",
        source: "service",
      }),
    ],
  ]);
});

it("runs every convergence suite through the environment helper", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const { resolve } = await import("node:path");
  const source = resolve(import.meta.dirname, "../src");
  const direct: string[] = [];
  for (const name of await readdir(source)) {
    if (!name.endsWith(".ts") || name === "verification-environment.ts") continue;
    if (/\brunVerificationSuite\s*\(/u.test(await readFile(resolve(source, name), "utf8")))
      direct.push(name);
  }
  // A direct call would run under the service manager's PATH, where `pnpm` is missing.
  expect(direct).toEqual([]);
});
