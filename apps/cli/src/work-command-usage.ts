// The usage of `lervo work`: each action as it is typed, and the notes under it (ADR-0700, ADR-1027).
import { messageText, type MessageId } from "@lervo/message-catalog";
import { MAXIMUM_HANDED_WAIT_HOURS } from "@lervo/repository-knowledge";

/** What each action takes, as it is typed. */
const syntaxLines = (): readonly string[] => [
  "  lervo work list [<item-id>] [--root <path>] [--json]",
  "  lervo work approved --commit <sha> [--root <path>] [--json]",
  "  lervo work assign --to <agent-id> --title <text> --done-when <text> --from <message-id>|none [--message <text>] [--parent <item-id>] [--after <item-id>]... [--reviews <item-id>] [--in <workspace-id>] [--root <path>] [--json]",
  `  lervo work assign <item-id> --to <agent-id> [--message <text>] [--in <workspace-id>] [--root <path>] [--json]   ${messageText("workUsage.handsOver")}`,
  "  lervo work done [<item-id>] [--commit <sha> [--branch <name>]] [--approve | --problem <reason>] [--message <text>] [--rule-kept <rule-id>...] [--rule-violated <rule-id>...] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work ask [<item-id>] --question <text> [--to <agent-id>] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work ask [<item-id>] --to owner --title <text> [--question <text>] [--done-when <text>] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work return <item-id> [--answer <text> | --reason <text>] [--message <text>] [--commit <sha> [--branch <name>]] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work drop <item-id> [--aside] [--message <text>] [--root <path>] [--json]",
  "  lervo work wait [<item-id>] --run [--within <duration>] [--root <path>] [--json] -- <program> [<argument>...]",
  "  lervo work wait [<item-id>] --until <time> [--root <path>] [--json]",
  "  lervo work wait [<item-id>] --for <item-id> [--root <path>] [--json]",
  "  lervo work wait [<item-id>] --landed <commit> [--root <path>] [--json]",
  "  lervo work next <item-id>... | none [--root <path>] [--json]",
  "  lervo work installed [<item-id>] --check <check-id> [--root <path>] -- <lervo argument>...",
  "  lervo work tested [<item-id>] --check <check-id> [--root <path>] -- <program> [<argument>...]",
];

/** What the usage says under the syntax, in this order. */
const USAGE_NOTES = [
  "workUsage.note.caller",
  "workUsage.note.list",
  "workUsage.note.newWork",
  "workUsage.note.from",
  "workUsage.note.askOwner",
  "workUsage.note.next",
  "workUsage.note.wait",
  "workUsage.note.installed",
  "workUsage.note.tested",
  "workUsage.note.message",
  "workUsage.note.approved",
  "workUsage.note.problem",
  "workUsage.note.answer",
  "workUsage.note.question",
  "workUsage.note.reason",
  "workUsage.note.ruleResults",
  "workUsage.note.learned",
] as const satisfies readonly MessageId[];

/** The usage of `lervo work`, made when it is shown: no other command pays for its messages. */
export const workUsage = (): string =>
  [
    ...syntaxLines(),
    ...USAGE_NOTES.map(
      (id) => `    ${messageText(id, { maximumHours: MAXIMUM_HANDED_WAIT_HOURS })}`,
    ),
  ].join("\n");
