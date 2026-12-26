import { dirname } from "node:path";
import { vi } from "vitest";

import * as command from "../src/provider-cli-command.js";
import * as detection from "../src/provider-cli-detection.js";

/**
 * How long a fixture's command may run. The product's own limit, 5 seconds for a version check, is
 * a limit on the host: on a busy one a healthy fixture passes it, the provider is not admitted, and
 * the cycle under test defers. Only a test of that limit should depend on it, with ports of its own.
 */
const FIXTURE_COMMAND_TIMEOUT_MILLISECONDS = 60_000;
const runProviderCliCommand = command.runProviderCliCommand;
const runFixtureCommand: typeof runProviderCliCommand = (
  executable,
  args,
  _timeoutMs,
  environment,
) => runProviderCliCommand(executable, args, FIXTURE_COMMAND_TIMEOUT_MILLISECONDS, environment);

/**
 * Confines provider CLI discovery to `home` so a failing fixture executable can never fall back
 * to a `claude` or `codex` installed on the developer's machine (Homebrew, ~/.local/bin, or the
 * login shell PATH). The login-shell lookup reports a PATH that still reaches `node` for fixture
 * shebangs but resolves no provider names; every other command runs for real, under the
 * fixture's own limit instead of the caller's.
 */
export function isolateProviderCliDetection(home: string) {
  // The identity check before a call runs its command without the detection ports.
  vi.spyOn(command, "runProviderCliCommand").mockImplementation(runFixtureCommand);
  return vi.spyOn(detection, "defaultProviderCliDetectionPorts").mockReturnValue({
    home,
    shell: process.execPath,
    prefixes: [],
    command: async (executable, args, timeoutMs, environment) => {
      if (args[0] === "-ilc" || args[0] === "-lc")
        return { status: "completed", stdout: `\0${dirname(process.execPath)}:/usr/bin:/bin\0` };
      return runFixtureCommand(executable, args, timeoutMs, environment);
    },
  });
}
