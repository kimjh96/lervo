import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, expect, it } from "vitest";

const setup = pathToFileURL(resolve(import.meta.dirname, "../lib/test-user-state.mjs"));
const run = mkdtempSync(resolve(tmpdir(), "lervo-isolation-"));
afterAll(() => rmSync(run, { recursive: true, force: true }));
const NAMES = [
  "LERVO_AGENT_ID",
  "LERVO_CONVERSATION_ID",
  "LERVO_SESSION_LABEL",
  "LERVO_USER_STATE_DIRECTORY",
  "LERVO_USER_CAPABILITY_ROOT",
  "LERVO_CI_TEST_PROFILE",
];

/** This process's environment without the setup's own markers, plus what a session brings. */
function sessionEnvironment(environment) {
  const base = { ...process.env };
  for (const name of Object.keys(base)) if (name.startsWith("LERVO_TEST_OWN_")) delete base[name];
  return { ...base, ...environment };
}

/** What the setup leaves of `NAMES` in a process that started with `environment`. */
function afterSetup(environment) {
  const script = `(await import(process.argv[1])).isolateTestUserState(process.argv[2]); console.log(JSON.stringify(${JSON.stringify(
    NAMES,
  )}.map((name) => process.env[name] ?? null)));`;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", script, setup.href, run],
    { encoding: "utf8", env: sessionEnvironment(environment) },
  );
  return Object.fromEntries(NAMES.map((name, index) => [name, JSON.parse(output)[index]]));
}

// What an agent's session brings: its identity, and the host's real Lervo state.
const SESSION = {
  LERVO_AGENT_ID: "agt_session",
  LERVO_CONVERSATION_ID: "wsp_session",
  LERVO_SESSION_LABEL: "Juno",
  LERVO_USER_STATE_DIRECTORY: "/Users/owner/Library/Application Support/Lervo",
  LERVO_USER_CAPABILITY_ROOT: "/Users/owner/.lervo/capabilities",
};

// What a CI shard brings: the measured profile its plan handed it (ADR-0779).
const SHARD = { LERVO_CI_TEST_PROFILE: '{"schemaVersion":2,"defaultWeight":700,"weights":{}}' };

it("runs tests as no agent, even from an agent's own session", () => {
  const left = afterSetup(SESSION);
  expect([left.LERVO_AGENT_ID, left.LERVO_CONVERSATION_ID, left.LERVO_SESSION_LABEL]).toEqual([
    null,
    null,
    null,
  ]);
});

it("never uses the session's real Lervo state, so no test writes the owner's registry", () => {
  const left = afterSetup(SESSION);
  expect(left.LERVO_USER_STATE_DIRECTORY).toMatch(new RegExp(`^${run}/user-state-[^/]+$`, "u"));
  expect(left.LERVO_USER_CAPABILITY_ROOT).toMatch(
    new RegExp(`^${run}/user-capabilities-[^/]+$`, "u"),
  );
});

it("keeps the directory it made for every test file of one process", () => {
  const script = `(await import(process.argv[1] + "?first")).isolateTestUserState(process.argv[2]); const first = process.env.LERVO_USER_STATE_DIRECTORY; (await import(process.argv[1] + "?second")).isolateTestUserState(process.argv[2]); console.log(JSON.stringify([first, process.env.LERVO_USER_STATE_DIRECTORY]));`;
  const [first, second] = JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "--eval", script, setup.href, run], {
      encoding: "utf8",
      env: sessionEnvironment(SESSION),
    }),
  );
  expect(first).toMatch(new RegExp(`^${run}/user-state-[^/]+$`, "u"));
  expect(second).toBe(first);
});

it("places by the committed profile in a test, not by the profile a shard was handed", () => {
  expect(afterSetup(SHARD).LERVO_CI_TEST_PROFILE).toBeNull();
});
