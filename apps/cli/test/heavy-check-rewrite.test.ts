// ADR-0717: the replaced command for a heavy check, its wait, and the heavy checks it leaves
// unslotted with a line saying so.
import { describe, expect, it } from "vitest";

import { checkSlotWaitSeconds, heavyCheckRewrite } from "../src/heavy-check-rewrite.js";

/** The shell step that runs the original without a slot unless the slot step gave up or was stopped. */
const UNSLOTTED = `{ __lervo_slot=$?; if [ "$__lervo_slot" -ne 75 ] && [ "$__lervo_slot" -lt 128 ]; then printf '%s\\n' "Lervo could not take a host check slot (exit $__lervo_slot), so this command runs without a slot." >&2 || :; else (exit "$__lervo_slot"); fi; }`;

const runtime = {
  node: "/usr/local/bin/node",
  entry: "/Users/me/.lervo/terminal-hooks/abc/runtime-v2.mjs",
};
const rewrite = (
  command: string,
  overrides: Partial<Parameters<typeof heavyCheckRewrite>[0]> = {},
) =>
  heavyCheckRewrite({
    command,
    timeoutMs: 120_000,
    permissionRefusal: null,
    locateRuntime: () => runtime,
    ...overrides,
  });

describe("the heavy check rewrite (ADR-0717)", () => {
  it("takes a slot through the hook runtime first and runs the original command unchanged after it", () => {
    const original = "cd apps/cli && pnpm test 2>&1 | tail -5";
    const result = rewrite(original);
    expect(result).toMatchObject({ kind: "rewrite" });
    if (result.kind !== "rewrite") return;
    expect(result.command).toBe(
      `'${runtime.node}' '${runtime.entry}' check-slots acquire --shell-pid $$ --max-wait-seconds 60 || ${UNSLOTTED} && {\n${original}\n}`,
    );
    expect(result.context).toContain("waits up to 60s");
    expect(result.context).toContain("exits 75 and runs nothing");
  });

  it("quotes a runtime path the shell would split", () => {
    const result = rewrite("tsc -p .", {
      timeoutMs: null,
      locateRuntime: () => ({ node: "/opt/it's here/node", entry: "/e.mjs" }),
    });
    expect(result.kind === "rewrite" && result.command).toMatch(/^'\/opt\/it'\\''s here\/node' /u);
  });

  it("leaves light commands, taken slots, and line continuations alone without looking for the runtime", () => {
    const locateRuntime = () => {
      throw new Error("looked for the runtime");
    };
    for (const command of [
      "git status",
      "lervo host check-slots acquire --shell-pid $$ --max-wait-seconds 5 && pnpm test",
      "pnpm test \\",
    ])
      expect(rewrite(command, { locateRuntime })).toEqual({ kind: "none" });
  });

  it("never lets a server started after a build hold a slot (Bora, pli_27b2ce6a)", () => {
    for (const command of ["pnpm build && pnpm start", "cargo build && ./target/debug/app"])
      expect(rewrite(command, { timeoutMs: null })).toEqual({
        kind: "unslotted",
        context: expect.stringContaining("also runs something that is not a check"),
      });
  });

  it("says a heavy check runs without a slot in a mode the provider refuses, or without the runtime", () => {
    expect(
      rewrite("pnpm build", {
        permissionRefusal: "Claude Code refuses the replaced command in permission mode default",
      }),
    ).toEqual({
      kind: "unslotted",
      context:
        "Lervo did not cap this heavy check: Claude Code refuses the replaced command in permission mode default, so it runs without a host check slot (ADR-0717).",
    });
    expect(rewrite("pnpm build", { locateRuntime: () => null })).toMatchObject({
      kind: "unslotted",
      context: expect.stringContaining("runtime that holds slots"),
    });
  });

  it("waits half the call's timeout, at least 5 seconds, and 30 minutes without one", () => {
    expect(checkSlotWaitSeconds(120_000)).toBe(60);
    expect(checkSlotWaitSeconds(600_000)).toBe(300);
    expect(checkSlotWaitSeconds(3000)).toBe(5);
    expect(checkSlotWaitSeconds(null)).toBe(1800);
  });
});
