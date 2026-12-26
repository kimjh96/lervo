import { afterEach, expect, it, vi } from "vitest";

import { runProviderCliCommand } from "../src/provider-cli-command.js";
import { defaultProviderCliDetectionPorts } from "../src/provider-cli-detection.js";
import { isolateProviderCliDetection } from "./provider-cli-detection-isolation.js";

afterEach(() => vi.restoreAllMocks());

const slowerThanItsLimit = ["-e", "setTimeout(() => console.log('1.0.0'), 200)"];

it.each([
  ["detection", () => defaultProviderCliDetectionPorts().command],
  ["the identity check before a call", () => runProviderCliCommand],
])("lets a fixture's version command outlast the product's limit in %s", async (_name, command) => {
  isolateProviderCliDetection("/nonexistent");
  expect(await command()(process.execPath, slowerThanItsLimit, 1)).toEqual({
    status: "completed",
    stdout: "1.0.0\n",
  });
});
