import type { ConversationItem } from "@lervo/session-host-contract";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import {
  baseNoticeMessages,
  codedNoticeSentences,
  memoryWaitSentences,
  memoryWaitUnexplained,
  noticeMessages,
  type NoticeSentence,
  outgrownCommandSentences,
  startNoticeMessages,
  unknownSeverity,
  workInactiveSentences,
} from "../src/features/conversation/view/notice-sentences";
import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import { everyMessage } from "./every-message";

const catalog = JSON.parse(
  readFileSync(join(import.meta.dirname, "../src/i18n/messages.en.json"), "utf8"),
) as Record<string, unknown>;

/** The catalog's words that are not a notice's sentence: what an unknown notice and its details say. */
const NOT_SENTENCES = new Set([
  "notice.unknown",
  "notice.unknown.code",
  "notice.workspace_base.unknown",
  "notice.work_message_unsure.unread",
]);

const sentences: readonly NoticeSentence[] = [
  ...Object.values(noticeMessages),
  ...Object.values(workInactiveSentences),
  ...Object.values(codedNoticeSentences).flatMap(({ coded, uncoded }) => [coded, uncoded]),
  ...Object.values(outgrownCommandSentences),
  ...Object.values(memoryWaitSentences),
  memoryWaitUnexplained,
  ...Object.values(startNoticeMessages),
  ...Object.values(baseNoticeMessages),
];

const notice = (
  code: string,
  parameters: Extract<ConversationItem, { kind: "lervo_notice" }>["parameters"] = {},
): ConversationItem => ({
  kind: "lervo_notice",
  itemId: "n1",
  createdAtMs: 1,
  state: "complete",
  code,
  parameters,
});
const render = (item: ConversationItem) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(
        ToolLinesProvider,
        { conversation: {}, opened: [] },
        createElement(ConversationItemView, { item }),
      ),
    ),
  );

describe("a notice's severity (ADE design patterns, \"Severity is the sentence's\")", () => {
  it("is set beside every notice sentence the catalog has", () => {
    const severities = new Map(
      sentences.map((sentence) => [sentence.message.id, sentence.severity]),
    );
    const missing = Object.keys(catalog)
      .filter((id) => id.startsWith("notice.") && !NOT_SENTENCES.has(id))
      .filter((id) => !["info", "warning", "failure"].includes(severities.get(id) ?? ""));
    expect(missing).toEqual([]);
  });

  it("follows the owner-confirmed table", () => {
    const severity = (code: string) => noticeMessages[code]?.severity;
    expect(severity("core_decoding_slow")).toBe("info");
    expect(severity("work_turn_late")).toBe("info");
    for (const { coded, uncoded } of Object.values(codedNoticeSentences)) {
      expect(coded.severity).toBe("warning");
      expect(uncoded.severity).toBe("warning");
    }
    expect(severity("work_message_unsure")).toBe("warning");
    expect(severity("message_not_given")).toBe("failure");
    expect(workInactiveSentences.upgrading.severity).toBe("info");
    expect(workInactiveSentences.failed.severity).toBe("failure");
  });

  it("shows a notice as its severity's shape, without a speaker's bold Lervo", () => {
    const slow = render(notice("core_decoding_slow"));
    expect(slow).toContain('data-severity="info"');
    expect(slow).toContain("Lervo was slow to read");
    expect(slow).not.toMatch(/>Lervo</u);
    expect(render(notice("message_not_given"))).toContain('data-severity="failure"');
    expect(render(notice("work_inactive", { reason: "event_writer_backup_failed" }))).toContain(
      'data-severity="failure"',
    );
  });

  it("shows the core's code beside an unrecorded turn end's words, and says when none came (pli_c7cb2628)", () => {
    const coded = render(
      notice("work_turn_unrecorded", { code: "event_writer_coordinate_invalid" }),
    );
    expect(coded).toContain('data-severity="warning"');
    expect(coded).toContain(
      "event_writer_coordinate_invalid: Lervo could not record that this turn ended,",
    );
    const uncoded = render(notice("work_turn_unrecorded"));
    expect(uncoded).toContain('data-severity="warning"');
    expect(uncoded).toContain("Lervo could not record that this turn ended, and no code says why.");
  });

  it.each([
    [
      "owner_words_unsaved",
      "ENOSPC: Your message went to the agent, but Lervo could not keep it to learn",
    ],
    ["work_call_unrecorded", "ENOSPC: The agent started its work, but Lervo could not record that"],
    ["work_message_unrecorded", "ENOSPC: Lervo could not record your message yet"],
    ["work_stop_unsaved", "ENOSPC: Lervo could not save your stop yet"],
  ])(
    "shows the core's code in %s's words, and says when none came (pli_13092416)",
    (code, words) => {
      const coded = render(notice(code, { code: "ENOSPC" }));
      expect(coded).toContain('data-severity="warning"');
      expect(coded).toContain(words);
      expect(coded).not.toContain("no code says why");
      const uncoded = render(notice(code));
      expect(uncoded).toContain('data-severity="warning"');
      expect(uncoded).toContain(", and no code says why");
      expect(uncoded).not.toContain("{code}");
    },
  );

  it("says what a command Lervo ended held, the limit, and the code (pli_1b5151a8)", () => {
    const outgrown = (ended: boolean) =>
      render(
        notice("command_outgrew_memory", {
          program: "python3.13",
          bytes: 14_620_000_000,
          limitBytes: 12 * 1024 ** 3,
          ended,
        }),
      );
    const all = outgrown(true);
    expect(all).toContain('data-severity="failure"');
    expect(all).toContain(
      "command_outgrew_memory: Lervo ended a command that took too much memory",
    );
    expect(all).toContain(
      "python3.13 and what it started held 13.6 GB, and one command may take 12.0 GB",
    );
    expect(all).toContain("Lervo stopped nothing else.");
    const left = outgrown(false);
    expect(left).toContain('data-severity="failure"');
    expect(left).toContain(
      "command_outgrew_memory: Lervo ended a command that took too much memory, but some of it may still run",
    );
    expect(left).toContain("quit python3.13 in Activity Monitor");
  });

  it("shows an ended command it cannot read as an unknown notice, not as blanks", () => {
    const partial = render(notice("command_outgrew_memory", { program: "python3.13" }));
    expect(partial).toContain('data-severity="warning"');
    expect(partial).toContain("cannot show this notice");
  });

  it.each([
    [{ reason: "critical" }, "This Mac is very low on memory"],
    [
      { reason: "level_unread" },
      "level_unread: Lervo could not read how much memory this Mac has left, so turns",
    ],
    [{ reason: "behind_others" }, "starts by itself after the ones ahead of it"],
    [
      { reason: "from_a_newer_core" },
      "next turn waits for memory on this Mac. It starts by itself",
    ],
    [{ reason: "toString" }, "next turn waits for memory on this Mac. It starts by itself"],
    [{}, "next turn waits for memory on this Mac. It starts by itself"],
  ])(
    "says why a turn waits for memory, and only that it waits for %j (pli_5f07955f)",
    (why, words) => {
      const line = render(notice("work_waits_for_memory", why)).replaceAll("&#x27;", "'");
      expect(line).toContain('data-severity="info"');
      expect(line).toContain(words);
      expect(line).not.toContain("from_a_newer_core");
    },
  );

  it.each([
    ["error_max_turns", "error_max_turns"],
    ["success", "provider_turn_failed"],
    ["unknown", "provider_turn_failed"],
  ])("puts a code that names a failure before a failed turn that ended as %s", (subtype, code) => {
    const line = render(notice("provider_turn_failed", { subtype })).replaceAll("&#x27;", "'");
    expect(line).toContain(`>${code}: The agent's turn ended without finishing.<`);
  });

  it("knows a coded and an uncoded sentence for every notice that something was not saved", () => {
    expect(Object.keys(codedNoticeSentences).sort()).toEqual([
      "owner_words_unsaved",
      "work_call_unrecorded",
      "work_message_unrecorded",
      "work_stop_unsaved",
      "work_turn_unrecorded",
    ]);
  });

  it("shows a code it does not know as a warning, never quieter than a known problem", () => {
    expect(unknownSeverity).toBe("warning");
    expect(render(notice("room_from_a_newer_core"))).toContain('data-severity="warning"');
  });
});
