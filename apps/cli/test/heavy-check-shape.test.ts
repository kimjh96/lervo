// ADR-0717: which shell commands are heavy checks, by their words alone, and whether a command runs
// nothing else that could keep a slot.
import { describe, expect, it } from "vitest";

import { heavyCheckCommand } from "../src/heavy-check-shape.js";

const heavyCheckShape = (command: string) => heavyCheckCommand(command)?.shape ?? null;

describe("heavy check shapes (ADR-0717)", () => {
  it.each([
    "pnpm test",
    "pnpm run build",
    "pnpm -r --filter @lervo/cli typecheck",
    "pnpm --filter=@lervo/cli test -- check-slot",
    "pnpm lint:fix",
    "pnpm quality:check",
    "pnpm check",
    "npm test",
    "npm t",
    "npm run lint",
    "npm -w apps/cli run build",
    "yarn test",
    "yarn workspace web build",
    "bun run check",
  ])("reads `%s` as a package script", (command) => {
    expect(heavyCheckShape(command)).toBe("package_script");
  });

  it.each([
    "tsc --noEmit -p apps/cli",
    "./node_modules/.bin/vitest run apps/cli/test/a.test.ts",
    "jest",
    "vitest",
    "eslint . --cache",
    "pnpm exec tsc -b",
    "pnpm dlx eslint src",
    "pnpm vitest run",
    "npx vitest@2 run",
    "npx -p typescript tsc",
    "yarn eslint src",
    "bunx tsc",
    "bun test",
    "npm exec eslint .",
  ])("reads `%s` as a heavy tool", (command) => {
    expect(heavyCheckShape(command)).toBe("heavy_tool");
  });

  it.each([
    "cargo build --release",
    "cargo +nightly test",
    "cargo clippy",
    "go test ./...",
    "go build",
  ])("reads `%s` as a compiler build", (command) => {
    expect(heavyCheckShape(command)).toBe("compiler_build");
  });

  it.each([
    "timeout 600 pnpm test",
    "timeout -s KILL 10m pnpm test",
    "env CI=1 pnpm test",
    "env -i CI=1 FORCE_COLOR=0 pnpm test",
    "nice -n 10 pnpm test",
    "nice -5 pnpm test",
    "nohup pnpm test",
    "time pnpm test",
    "command pnpm test",
    "command -p pnpm test",
    "timeout 600 env CI=1 nice pnpm test",
  ])("reads `%s` past its prefix commands", (command) => {
    expect(heavyCheckShape(command)).toBe("package_script");
  });

  it("knows a command that runs only checks and short commands from one that also runs a server", () => {
    expect(heavyCheckCommand("cd apps/cli && pnpm test 2>&1 | tail -20")).toEqual({
      shape: "package_script",
      checkOnly: true,
    });
    expect(heavyCheckCommand("pnpm lint && pnpm typecheck; git status")?.checkOnly).toBe(true);
    for (const command of [
      "pnpm build && pnpm start",
      "cargo build && ./target/debug/app",
      "tsc -p . && node dist/server.js",
      "pnpm test; python3 -m http.server",
    ])
      expect(heavyCheckCommand(command)?.checkOnly, command).toBe(false);
  });

  it("finds a heavy statement anywhere in a command, after its variables and a cd", () => {
    expect(heavyCheckShape("cd apps/cli && CI=1 pnpm test 2>&1 | tail -20")).toBe("package_script");
    expect(heavyCheckShape("git status; tsc -p . > out.txt")).toBe("heavy_tool");
    // In a subshell and after a reserved word (ADR-0989).
    expect(heavyCheckShape("(cd apps/cli && pnpm test)")).toBe("package_script");
    expect(heavyCheckShape("if true; then time tsc -p .; fi")).toBe("heavy_tool");
  });

  it.each([
    "pnpm test --watch",
    "pnpm test:watch",
    "pnpm dev",
    "vitest watch",
    "vitest dev",
    "tsc -w",
    "tsc --watch -p .",
    "jest --watchAll",
    "eslint --version",
    "tsc -v",
    "cargo --version",
    "cargo test --help",
    "go vet ./...",
    "cargo run",
    "pnpm install",
    "npm run start",
    "npm install",
    "yarn add vitest",
    "pnpm exec prettier --check .",
    "git push",
    "node scripts/quality/pre-push-check.mjs",
    "timeout 5 sleep 1",
    "command -v vitest",
    "command -V tsc",
    "command -pv vitest",
    "command -vp vitest",
    "command -p -v vitest",
    "command -pV tsc",
    "ls node_modules/.bin/tsc",
    "cat <<EOF\npnpm test\nEOF",
    "",
  ])("leaves `%s` alone", (command) => {
    expect(heavyCheckShape(command)).toBeNull();
  });
});
