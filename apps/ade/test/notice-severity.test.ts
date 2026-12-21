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
  noticeMessages,
  type NoticeSentence,
  startNoticeMessages,
  unknownSeverity,
  workInactiveSentences,
} from "../src/features/conversation/view/notice-sentences";
import { ConversationItemView } from "../src/features/conversation/view/renderers";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider";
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
  ...Object.values(startNoticeMessages),
  ...Object.values(baseNoticeMessages),
];

const notice = (code: string, parameters: Record<string, string> = {}): ConversationItem => ({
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
      "Lervo could not record that this turn ended (event_writer_coordinate_invalid)",
    );
    const uncoded = render(notice("work_turn_unrecorded"));
    expect(uncoded).toContain('data-severity="warning"');
    expect(uncoded).toContain("Lervo could not record that this turn ended, and no code says why.");
  });

  it.each([
    ["owner_words_unsaved", "could not keep it to learn your rules from (ENOSPC)"],
    ["work_call_unrecorded", "Lervo could not record that (ENOSPC)"],
    ["work_message_unrecorded", "Lervo could not record your message yet (ENOSPC)"],
    ["work_stop_unsaved", "Lervo could not save your stop yet (ENOSPC)"],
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
