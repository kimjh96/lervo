import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, it } from "vitest";

const setup = pathToFileURL(resolve(import.meta.dirname, "../lib/test-user-state-isolation.mjs"));
const NAMES = ["LERVO_AGENT_ID", "LERVO_CONVERSATION_ID"];

it("runs tests as no agent, even from an agent's own session", () => {
  const script = `await import(process.argv[1]); console.log(JSON.stringify(${JSON.stringify(
    NAMES,
  )}.map((name) => process.env[name] ?? null)));`;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", script, setup.href],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        LERVO_USER_STATE_DIRECTORY: "/nonexistent",
        LERVO_USER_CAPABILITY_ROOT: "/nonexistent",
        LERVO_AGENT_ID: "agt_session",
        LERVO_CONVERSATION_ID: "wsp_session",
      },
    },
  );
  expect(JSON.parse(output)).toEqual([null, null]);
});
