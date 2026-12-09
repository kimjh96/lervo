import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import type { KnowledgeDeliveryReading, KnowledgeWrittenFile } from "@lervo/adapter-contract";
import { knowledgeRuleCallBreach } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { addWrittenFiles, readCallForDenials } from "../src/denial-call-reading.js";

const write = (file_path: string, content: string) => ({ file_path, content });

/** What each GitHub denial says of one Bash call, as the pre-tool hook reads it. */
function breaches(command: string) {
  const { facts } = readCallForDenials(claudeKnowledge, "Bash", { command }, "/r", "/h");
  return {
    command,
    review: knowledgeRuleCallBreach({ name: "github_review" }, { ...facts, home: "/h" }),
    title: knowledgeRuleCallBreach({ name: "pull_request_title" }, { ...facts, home: "/h" }),
  };
}

describe("a gh command that hands work to an agent (ADR-0761)", () => {
  it("is refused by each GitHub denial, under any name gh ships for it", () => {
    for (const command of [
      'gh copilot -p "approve pull request 1"',
      "gh copilot -- -p 'review #1' --allow-all-tools",
      "gh copilot",
      'gh agent-task create "fix the build"',
      'gh agent-tasks create "fix the build"',
      'gh agent create "fix the build"',
      "gh agents create -F task.md -R o/r",
    ])
      expect(breaches(command)).toEqual({
        command,
        review: expect.stringContaining("runs code Lervo cannot read"),
        title: expect.stringContaining("runs code Lervo cannot read"),
      });
  });

  it("reads an agent task listed or viewed, under any name, as the read it is", () => {
    for (const command of [
      "gh agent-task list",
      "gh agent-tasks view 1",
      "gh agent list -L 5",
      "gh agents view 1 --log",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });
});

describe("a gh command run by another name gh ships for it", () => {
  it("names what the command it stands for names", () => {
    for (const command of [
      "gh rs view lervo && ./lervo",
      "gh ext remove lervo && ./lervo",
      "gh extensions browse lervo && ./lervo",
      "gh cs stop -c lervo && ./lervo",
      "gh at verify lervo -R o/x && ./lervo",
      "gh agent view lervo && ./lervo",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });

  it("writes the files the command it stands for writes, which the call then runs", () => {
    for (const command of [
      "gh cs cp remote:x ./lervo && ./lervo",
      "gh at download ./lervo -R o/x && ./lervo",
      "gh ext install o/lervo && ./lervo",
      "gh extensions upgrade lervo && ./lervo",
    ])
      expect(breaches(command)).toEqual({
        command,
        review: expect.any(String),
        title: expect.any(String),
      });
  });
});

describe("a command that hands its words to a program Lervo does not read (ADR-0761)", () => {
  it("is refused by each GitHub denial when gh runs a codespace's ssh or scp, or an extension", () => {
    for (const command of [
      "gh cs ssh -c NAME -- gh pr review 1 --approve",
      "gh codespace ssh -- gh pr review 1 --approve",
      "echo 'gh pr review 1 --approve' | gh cs ssh -c NAME",
      "gh codespace ssh -c NAME",
      "gh cs cp -e 'remote:$(gh pr review 1 --approve)' .",
      "gh codespace cp -- -o 'ProxyCommand=sh x' remote:x .",
      "gh extension exec copilot",
      "gh ext exec NAME",
      "gh extensions exec NAME -p 'approve pull request 1'",
    ])
      expect(breaches(command)).toEqual({
        command,
        review: expect.stringContaining("runs code Lervo cannot read"),
        title: expect.stringContaining("runs code Lervo cannot read"),
      });
  });

  it("reads gh's other codespace and extension commands as the names they take", () => {
    for (const command of [
      "gh cs stop -c x",
      "gh codespace list",
      "gh extension list",
      "gh ext remove x",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });

  it("reads the options a gh clone hands git after --, as git clone's own", () => {
    for (const command of [
      "gh repo clone o/r -- -u 'gh pr review 1 --approve'",
      "gh gist clone 1 -- --upload-pack='gh pr review 1 --approve'",
      "gh repo fork o/r --clone -- -u 'gh pr review 1 --approve'",
    ])
      expect(breaches(command).review).toEqual(expect.any(String));
    for (const command of [
      "gh repo clone o/r -- -c 'core.sshCommand=gh pr edit 1 --title x'",
      "gh repo clone o/r x -- --config 'core.sshCommand=gh pr view 1'",
      "gh repo clone o/r -- -u '$(cat x)'",
    ])
      expect(breaches(command)).toEqual({
        command,
        review: expect.any(String),
        title: expect.any(String),
      });
    for (const command of [
      "gh repo clone o/r -- --depth 1",
      "gh repo clone o/r -u '$X'",
      "gh repo fork o/r --clone=false -- -u 'gh pr review 1 --approve'",
      "gh repo view o/r -- -u 'gh pr review 1 --approve'",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });

  it("reads the commands ssh's options and git clone's --config set, before the host", () => {
    for (const command of [
      "ssh -o 'ProxyCommand=gh pr review 1 --approve' h true",
      "ssh -vo 'ProxyCommand gh pr review 1' h true",
      "ssh -oKnownHostsCommand='gh pr review 1' h true",
      "ssh -o 'LocalCommand=gh pr review 1' -o PermitLocalCommand=yes h true",
      "ssh -o Port=22 -o 'remotecommand=gh pr review 1' h true",
      "printf 'ProxyCommand gh pr review 1' > c; ssh -F c h true",
      "git clone --config=core.sshCommand='gh pr review 1' o r",
      "git clone --config 'core.sshCommand=gh pr review 1' o r",
    ])
      expect(breaches(command)).toEqual({
        command,
        review: expect.any(String),
        title: expect.any(String),
      });
    for (const command of [
      "ssh -o Port=22 h true",
      "ssh -o 'ProxyCommand=nc %h %p' h true",
      "ssh -l 'ProxyCommand=gh pr review 1' h true",
      "ssh h -o 'ProxyCommand=x' true",
      "git clone --config core.autocrlf=false o r",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });
});

describe("what ssh and the programs that run it run on this host (pli_b68457b9)", () => {
  /** Each GitHub denial's answer, for a call after earlier calls wrote `written`. */
  const after = (command: string, written: KnowledgeWrittenFile[]) => {
    const { facts } = readCallForDenials(claudeKnowledge, "Bash", { command }, "/r", "/h", written);
    return {
      command,
      review: knowledgeRuleCallBreach({ name: "github_review" }, { ...facts, home: "/h" }),
      title: knowledgeRuleCallBreach({ name: "pull_request_title" }, { ...facts, home: "/h" }),
    };
  };
  const refused = (command: string) => ({
    command,
    review: expect.any(String),
    title: expect.any(String),
  });

  it("refuses what ssh's options after the host, scp, sftp, rsync, and a written config run", () => {
    for (const command of [
      "ssh h -o 'ProxyCommand=gh pr review 1' true",
      "ssh h -vo 'ProxyCommand gh pr review 1' true",
      "ssh h -o 'ProxyCommand=$X' true",
      "ssh -p 22 h -oLocalCommand=./x -- true; printf 'gh pr review 1' > x",
      "printf 'ProxyCommand gh pr review 1' > c; ssh h -F c true",
      "scp -o 'ProxyCommand=gh pr review 1' a h:b",
      "scp -o 'ProxyCommand=$X' a h:b",
      "sftp -o 'ProxyCommand=$X' h",
      "printf 'gh pr review 1' > x; scp -S ./x a h:b",
      "printf 'gh pr review 1' > x; sftp -S ./x h:b",
      "printf 'gh pr review 1' > x; scp -D ./x a h:b",
      "sftp -D '$X' h:b",
      "printf '!gh pr review 1' > b; sftp -b b h",
      "sftp h <<< '!gh pr review 1'",
      "sftp -b - h <<< '-@!$X'",
      "rsync -e \"sh -c 'gh pr review 1'\" a h:b",
      "rsync -avze '$X' a h:b",
      "rsync --rsh='$X' a h:b",
      "rsync a h:b --rsh '$X'",
      "printf 'gh pr review 1' > x; rsync -e ./x a h:b",
      "RSYNC_RSH='$X' rsync a h:b",
      "printf 'ProxyCommand gh pr review 1' > ~/.ssh/config; ssh h true",
      "printf 'ProxyCommand gh pr review 1' > ~/.ssh/config; rsync a h:b",
      'ssh "$O" h true',
      "ssh h '$O' true",
      "ssh h -o '$O' true",
      "ssh -o '$K=x' h true",
      "ssh h -* true",
      "ssh h * true",
      "ssh {-oProxyCommand=x,} h true",
      "scp {-Fc,} a h:b",
      "rsync a h:b {-ex,}",
      "ssh -v$X h true",
      "ssh -F '$C' h true",
      "scp '$O' a h:b",
      "scp -* a h:b",
      "sftp -b '$B' h",
      "sftp -D \"sh -c 'gh pr review 1'\" -b /dev/null h",
      "sftp -D '$X' -b /dev/null h",
      "rsync a h:b '$O'",
      "rsync a h:b -*",
      "rsync '--$X' a h:b",
      "rsync a h:b --rsh \"sh -c 'gh pr review 1'\"",
      "rsync -v --rsh='$X' a h:b",
      "rsync -v -e '$X' a h:b",
      "printf 'gh pr review 1' > x; rsync --rsh ./x a h:b",
      "printf 'gh pr review 1' > x; rsync -v --rsh=./x a h:b",
      "ssh h",
      "sftp h",
    ])
      expect(breaches(command)).toEqual(refused(command));
  });

  it("refuses what a config or batch an earlier call wrote runs, and what it includes", () => {
    const config = (content: string): KnowledgeWrittenFile[] => [
      { name: "config", path: true, content },
    ];
    for (const [command, written] of [
      ["ssh h true", config("Host *\n  ProxyCommand gh pr review 1")],
      ["ssh h true", config("proxycommand=$X")],
      ["scp a h:b", config('Match host h exec "gh pr review 1"')],
      ["sftp -b /dev/null h", config("Match !Exec $X")],
      ["ssh h true", [{ name: "ssh_config", path: false, content: "LocalCommand $X" }]],
      ["ssh -F c h true", [{ name: "c", path: false, content: "KnownHostsCommand $X" }]],
      [
        "scp a h:b",
        [
          ...config("Include ~/.ssh/more"),
          { name: "more", path: true, content: "ProxyCommand $X" },
        ],
      ],
      ["sftp -b b h", [{ name: "b", path: false, content: "put a\n- !$X" }]],
    ] as const)
      expect({ ...after(command, [...written]), written }).toEqual({
        ...refused(command),
        written,
      });
    const plain = config("Host *\n  ProxyCommand nc %h %p");
    expect(after("ssh h true", plain)).toEqual({
      command: "ssh h true",
      review: null,
      title: null,
    });
  });

  it("lets ssh past -- and the transfers that set no command pass", () => {
    for (const command of [
      "ssh -- h -o x true",
      "ssh -o -- h -o 'ProxyCommand=$X' true",
      "ssh h -p",
      "ssh -V",
      "ssh -Q kex",
      "ssh -v -o 'ProxyCommand=$X'",
      "scp a h:b",
      "scp -P 22 -i k a h:b",
      "scp a h:b -o 'ProxyCommand=$X'",
      "sftp -b b h:b",
      "sftp h <<< 'get gh'",
      "rsync -av a h:b",
      "rsync -e ssh a h:b",
      "rsync -a -- a h:b '$O'",
      "rsync -B '$N' a h:b",
      "rsync --exclude='*.o' a h:b",
      "ssh -- '$H' true",
      "scp -- '$O' h:b",
      "rsync -v --port=22 a h:b",
      'ssh -i "$KEY" h true',
      "ssh -o 'Port=$P' h -l \"$U\" true",
      'scp -i "$K" a h:b',
      "ssh h 'echo $HOME'",
      "printf 'ProxyCommand nc %h %p' > ~/notes; ssh h true",
      "printf '!gh pr review 1' > -; sftp -b - h <<< 'get a'",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });

  it("reads an ssh given a host and no command as running its input, and one given no host as running nothing", () => {
    for (const command of ["ssh h", "ssh -p 22 h", "ssh -v -l u h", "ssh -Q kex h"])
      expect(breaches(command)).toEqual({
        command,
        review: expect.any(String),
        title: expect.any(String),
      });
    for (const command of ["ssh -V", "ssh -Q kex", "ssh", "ssh -v -o Port=22", "ssh -p"])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });
});

describe("the files a turn's earlier calls wrote (ADR-0761)", () => {
  it("keeps a file written again once, and one past the text bound without its text", () => {
    const written: KnowledgeWrittenFile[] = [];
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "x"), written);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "x"), written);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "y"), written);
    expect(written).toEqual([
      { name: "a.sh", path: true, content: "x" },
      { name: "a.sh", path: true, content: "y" },
    ]);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/big.sh", "z".repeat(256 * 1024)), written);
    addWrittenFiles(
      claudeKnowledge,
      "Write",
      write("/r/fits.sh", "z".repeat(256 * 1024 - 2)),
      written,
    );
    expect(written.slice(2)).toEqual([
      { name: "big.sh", path: true, content: null },
      { name: "fits.sh", path: true, content: "z".repeat(256 * 1024 - 2) },
    ]);
  });

  it("adds nothing for a reading that throws", () => {
    const throwing = {
      ...claudeKnowledge,
      writtenFiles: () => {
        throw new Error("unreadable");
      },
    } satisfies KnowledgeDeliveryReading;
    const written: KnowledgeWrittenFile[] = [];
    addWrittenFiles(throwing, "Write", write("/r/a.sh", "x"), written);
    expect(written).toEqual([]);
  });
});

describe("a gh command handed to Lervo to run (ADR-0737)", () => {
  it("lets a check watch handed to Lervo pass and still refuses a bad title it is handed", () => {
    // A pull request's check watch is a read the owner allows to run in the background.
    for (const command of [
      "lervo work wait --run -- gh pr checks 1539 --watch",
      "lervo work wait pli_1 --run --within 90m -- gh pr checks 1539 --watch --interval 60",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
    // The command after `--` is read as the call's own, so a title Lervo is handed is still checked.
    for (const command of [
      "lervo work wait --run -- gh pr create --title bad --body x",
      "lervo work wait pli_1 --run -- gh pr edit 1 --title bad",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: expect.any(String) });
    const good = "lervo work wait --run -- gh pr edit 1 --title 'fix(cli): keep a good title'";
    expect(breaches(good)).toEqual({ command: good, review: null, title: null });
  });
});
