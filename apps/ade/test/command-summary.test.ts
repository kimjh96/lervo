import { describe, expect, it } from "vitest";

import { commandSummary } from "../src/features/conversation/view/ToolLine/command-summary";

describe("a shell command's closed tool line", () => {
  it("names the program and its subcommand", () => {
    expect(commandSummary("cd /Users/me/repo && git status --short | head")).toBe("git status");
    expect(commandSummary("git -C /repo log --oneline -5")).toBe("git log");
    expect(commandSummary("pnpm -s ade:check > /tmp/log 2>&1; echo done")).toBe("pnpm ade:check");
    expect(commandSummary("gh pr view 697 --json state -q .state")).toBe("gh pr view");
    expect(commandSummary("lervo workstream update --actor agent")).toBe("lervo workstream update");
    expect(commandSummary("FOO=1 sudo /opt/homebrew/bin/cargo test -p x")).toBe("cargo test");
  });

  it("keeps quoted arguments and paths out", () => {
    expect(commandSummary(`python3 -c "import time; time.sleep(120)"`)).toBe("python3");
    expect(commandSummary("node scripts/build-catalog.mjs")).toBe("node");
    expect(commandSummary(`grep -n "a && b" file.ts`)).toBe("grep file.ts");
  });

  it("names nothing for a line without a program", () => {
    expect(commandSummary("cd /repo")).toBeNull();
    expect(commandSummary("   ")).toBeNull();
    expect(commandSummary(`"$HOME/bin/tool" run`)).toBe("tool run");
  });

  it("reads quotes across separators, and one that never closes to the line's end", () => {
    expect(commandSummary(`cd "/a && b"; git commit -m "one; two"`)).toBe("git commit");
    expect(commandSummary(`X='a;b' node run`)).toBe("node run");
    expect(commandSummary(`cd /repo && echo "never closed && git status`)).toBe("echo");
    expect(commandSummary(`git status || "`)).toBe("git status");
  });

  it("names the program of a long script from its first parts", () => {
    const script = `cd /repo\npython3 - <<'EOF'\n${"value = 'a; b'\n".repeat(20_000)}EOF`;
    expect(commandSummary(script)).toBe("python3");
  });
});
