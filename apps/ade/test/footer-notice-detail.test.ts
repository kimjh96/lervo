import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { NoticeDetail } from "../src/features/connection/view/NoticeDetail/NoticeDetail";
import { NoticeLine } from "../src/features/connection/view/NoticeLine/NoticeLine";
import { everyMessage } from "./every-message";

describe("the detail of No Lervo knowledge yet", () => {
  it("names both commands in the monospace face", () => {
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(NoticeDetail, { notice: { kind: "knowledgeEmpty" } }),
      ),
    );
    const commands = [...html.matchAll(/<code class="[^"]*">([^<]*)<\/code>/gu)].map(
      (match) => match[1],
    );
    expect(commands).toEqual(["lervo knowledge store export", "lervo knowledge store import"]);
    expect(html.replace(/<[^>]+>/gu, "")).toBe(
      "Run lervo knowledge store export on a host that has it, then lervo knowledge store import here.",
    );
  });
});

describe("the update notice (pli_b5033c07)", () => {
  const render = (element: Parameters<typeof createElement>[0], props: object) =>
    renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(element, props),
      ),
    );
  const text = (html: string) => html.replace(/<[^>]+>/gu, "").replaceAll("&#x27;", "'");
  const tone = (html: string) => /data-tone="([a-z]+)"/u.exec(html)?.[1];
  const line = (stops: number | null) =>
    render(NoticeLine, {
      notice: { kind: "updated", stops },
      more: 0,
      open: false,
      onToggle: () => undefined,
      onAction: () => undefined,
    });

  it("says what Restart stops, as the turns that run now are", () => {
    const detail = (stops: number | null) =>
      text(render(NoticeDetail, { notice: { kind: "updated", stops } }));
    expect(detail(null)).toBe("Working agents keep working.");
    expect(detail(0)).toBe("No agent is working now, so nothing stops. Conversations continue.");
    expect(detail(1)).toBe("1 working agent's turn stops. Conversations continue.");
    expect(detail(2)).toBe("2 working agents' turns stop. Conversations continue.");
  });

  it("is amber only while Restart would stop turns that run, and accent otherwise", () => {
    expect(tone(line(null))).toBe("accent");
    expect(tone(line(0))).toBe("accent");
    expect(tone(line(2))).toBe("attention");
    // The sentence and the action stay the same.
    expect(text(line(2))).toBe(text(line(null)));
  });
});

describe("the details' own chunk (ADE performance, Size)", () => {
  it("leaves the detail sentences out of the start catalog", async () => {
    const start = (await import("../src/i18n/generated/en/start.json")).default;
    const details = (await import("../src/i18n/generated/en/notice-detail.json")).default;
    expect(Object.keys(details)).toContain("connection.notice.knowledgeEmpty.detail");
    for (const id of Object.keys(details)) expect(start).not.toHaveProperty(id);
  });

  it("leaves the footer's sentences out of the start catalog (pli_2eaeeac4)", async () => {
    const start = (await import("../src/i18n/generated/en/start.json")).default;
    const footer = (await import("../src/i18n/generated/en/footer-notices.json")).default;
    expect(Object.keys(footer)).toContain("connection.notice.connecting");
    for (const id of Object.keys(footer)) expect(start).not.toHaveProperty(id);
  });

  it("renders a detail at once after the footer loaded the chunk, so its space opens in full", async () => {
    const lazy = await import("../src/features/connection/view/NoticeDetail/LazyNoticeDetail");
    await lazy.loadNoticeDetails();
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(lazy.NoticeDetail, { notice: { kind: "updated", stops: null } }),
      ),
    );
    expect(html.replace(/<[^>]+>/gu, "")).toBe("Working agents keep working.");
  });
});

describe("the detail of Lervo could not start (pli_1ba304e2)", () => {
  const detail = (notice: Parameters<typeof NoticeDetail>[0]["notice"]) =>
    renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(NoticeDetail, { notice }),
      ),
    ).replace(/<[^>]+>/gu, "");

  it("names the code that tells why, for the core as for the session host", () => {
    expect(detail({ kind: "startFailed", of: "core", code: "core_program_not_found" })).toBe(
      "core_program_not_found: Waiting work cannot start until Lervo starts.",
    );
    expect(
      detail({ kind: "startFailed", of: "sessionHost", code: "session_host_unavailable" }),
    ).toBe("session_host_unavailable: Lervo could not start the session host.");
  });
});

describe("a problem only a person can solve", () => {
  const render = (element: Parameters<typeof createElement>[0], props: object) =>
    renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(element, props),
      ),
    );
  const text = (html: string) => html.replace(/<[^>]+>/gu, "").replaceAll("&#x27;", "'");
  const said = (item: object) => {
    const notice = {
      kind: "attention",
      item: { id: "a", path: null, name: null, command: null, reason: null, ...item },
    };
    return [
      text(render(NoticeLine, { notice, more: 0, open: false, onAction: () => undefined })),
      text(render(NoticeDetail, { notice })),
    ];
  };

  it("says what is wrong, the next step, and the code", () => {
    expect(said({ code: "git_index_lock_stale", path: "/work/.git/index.lock" })).toEqual([
      "A Git lock blocks commits",
      "git_index_lock_stale: Lervo sees no program using the lock, but one it cannot see may. Close every editor, container, and computer that uses this repository, then delete /work/.git/index.lock.",
    ]);
    expect(
      said({ code: "knowledge_save_kept", name: "docs/guide.md", path: "kept/docs/guide.md" }),
    ).toEqual([
      "Lervo kept an older save",
      "knowledge_save_kept: docs/guide.md was saved twice while Lervo was writing it, and the newer save is in place. Compare it with kept/docs/guide.md, keep what you need, then delete the older file.",
    ]);
    // The records' permissions or their content can be why they do not read.
    expect(said({ code: "agent_memory_unattributed", path: "/s/launches.json" })[1]).toBe(
      "agent_memory_unattributed: If your account cannot open /s/launches.json, make it readable. If it is damaged, start a conversation: Lervo keeps the damaged file and goes on from what still reads.",
    );
    expect(said({ code: "launch_records_set_aside", path: "/s" })).toEqual([
      "Lervo could not list its data folder",
      "launch_records_set_aside: Make /s readable for your account.",
    ]);
  });

  it("names the step that fits when one code has two", () => {
    const record = { code: "turn_judgments_unreadable", path: "judgments.json" };
    expect(said(record)[1]).toBe(
      "turn_judgments_unreadable: Repair judgments.json or move it aside.",
    );
    // The record may be a newer Lervo's, or damaged; moved aside, a newer one's judgments are lost.
    expect(said({ ...record, command: "lervo host upgrade" })[1]).toBe(
      "turn_judgments_unreadable: A newer version of Lervo may have written judgments.json. Run lervo host upgrade to update this one. If this stays, repair the file; do not move it aside.",
    );
    const resident = { code: "cli_resident_stale", name: "lervo x", command: "run it" };
    expect(said({ ...resident, reason: "host_follow" })[1]).toBe(
      "cli_resident_stale: Run run it to restart lervo x.",
    );
    expect(said({ ...resident, reason: "knowledge_worker" })[1]).toBe(
      "cli_resident_stale: Stop lervo x with Ctrl-C in its terminal, then run run it again.",
    );
  });

  it("keeps each option of a command on one line, and the command's text as it was", () => {
    const item = {
      id: "a",
      path: "a/b.json",
      name: null,
      reason: null,
      command: "x up --apply -k",
    };
    const notice = { kind: "attention", item: { ...item, code: "turn_judgments_unreadable" } };
    const html = render(NoticeDetail, { notice });
    const options = [...html.matchAll(/<span[^>]*>(-[^<]*)<\/span>/gu)].map((match) => match[1]);
    expect(options).toEqual(["--apply", "-k"]);
    expect(text(html)).toContain("Run x up --apply -k to update");
  });

  it("still says where to look for a code only a newer core knows", () => {
    expect(said({ code: "something_new" })).toEqual([
      "Lervo needs you",
      "something_new: Run lervo application attention to see what to do.",
    ]);
  });

  it("says that it does not know when a check failed", () => {
    const notice = { kind: "attentionUnread", codes: ["core_unavailable", "x_failed"] };
    expect(text(render(NoticeDetail, { notice }))).toBe(
      "core_unavailable, x_failed: Whether something needs you is not known. Lervo checks again on its own.",
    );
  });
});
