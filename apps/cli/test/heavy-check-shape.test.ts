// ADR-0717: which shell commands are heavy checks, by their words alone.
import { describe, expect, it } from "vitest";

import { heavyCheckShape } from "../src/heavy-check-shape.js";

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

  it("finds a heavy statement anywhere in a command, after its variables and a cd", () => {
    expect(heavyCheckShape("cd apps/cli && CI=1 pnpm test 2>&1 | tail -20")).toBe("package_script");
    expect(heavyCheckShape("git status; tsc -p . > out.txt")).toBe("heavy_tool");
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
    "ls node_modules/.bin/tsc",
    "cat <<EOF\npnpm test\nEOF",
    "",
  ])("leaves `%s` alone", (command) => {
    expect(heavyCheckShape(command)).toBeNull();
  });
});
