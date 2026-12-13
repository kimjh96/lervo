import { LERVO, OWNER, type WorkParty } from "@lervo/repository-knowledge";
import { coreLinkProtocolDocument } from "@lervo/session-host-contract";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import {
  mentionsShown,
  nextShown,
  NOTICE_VALUE_UNITS,
  noticeValue,
  WorkNotices,
} from "../src/work-notices.js";

const document = coreLinkProtocolDocument();
const ajv = new Ajv2020({ strict: true });
ajv.addSchema(document);
const validateCoreLinkResponse = ajv.getSchema(`${String(document.$id)}#/$defs/CoreLinkResponse`)!;

function notices() {
  const written: Record<string, unknown>[] = [];
  const made = new WorkNotices(() => 1);
  const write = (line: string) => written.push(JSON.parse(line) as never) > 0;
  return { made, written, write };
}

describe("lines for a conversation (ADR-0700)", () => {
  it("go to the app at once, though no session says anything", () => {
    const { made, written, write } = notices();
    made.add("s1", "work_stop_unsaved", undefined);
    expect(written).toEqual([]);
    made.sendWith(write);
    made.add("s2", "work_inactive", { reason: "terminal_hook_reader_stale" });
    expect(written).toEqual([
      {
        kind: "core.notices",
        notices: [{ sessionId: "s1", code: "work_stop_unsaved", parameters: {}, createdAtMs: 1 }],
      },
      {
        kind: "core.notices",
        notices: [
          {
            sessionId: "s2",
            code: "work_inactive",
            parameters: { reason: "terminal_hook_reader_stale" },
            createdAtMs: 1,
          },
        ],
      },
    ]);
    for (const message of written) expect(validateCoreLinkResponse(message)).toBe(true);
    // None is told twice.
    expect(made.lines("s1")).toEqual([]);
  });

  it("say which names of a turn a record backs, by IDs alone (rule_5a63f674)", () => {
    const { made, written, write } = notices();
    made.sendWith(write);
    const item = `pli_${"a".repeat(24)}`;
    made.add("s1", "work_mentions", mentionsShown([{ agentId: "agt_orin", itemId: item }]));
    // Every name the turn said is unbacked.
    made.add("s1", "work_mentions", mentionsShown([]));
    const many = Array.from({ length: 20 }, (_, n) => ({ agentId: `agt_n${n}`, itemId: item }));
    made.add("s1", "work_mentions", mentionsShown(many));
    const lines = written.flatMap(({ notices: sent }) => sent as { parameters: object }[]);
    // `turn` says the names were judged in every message of the turn (pli_6e2c6336); it takes one
    // of the line's 16 values, so 15 names fit.
    expect(lines.map(({ parameters }) => parameters)).toMatchObject([
      { turn: "true", mention0: `agt_orin ${item}` },
      { turn: "true" },
      { turn: "true", mention0: `agt_n0 ${item}`, mention14: `agt_n14 ${item}` },
    ]);
    expect(Object.keys(lines[1]!.parameters)).toEqual(["turn"]);
    expect(Object.keys(lines[2]!.parameters)).toHaveLength(16);
    expect(lines[2]!.parameters).not.toHaveProperty("mention15");
    for (const message of written) expect(validateCoreLinkResponse(message)).toBe(true);
  });

  it("say each named step with who gave it, who holds it, and its title (ADR-0731)", () => {
    const { made, written, write } = notices();
    made.sendWith(write);
    const item = `pli_${"b".repeat(24)}`;
    const agent = (agentId: string): WorkParty => ({ kind: "agent", agentId, workspaceId: "wsp" });
    const step = (n: number) => ({
      itemId: item,
      requester: n === 0 ? OWNER : n === 3 ? LERVO : agent("agt_eren"),
      holder: n === 4 ? LERVO : agent("agt_orin"),
      title: n === 1 ? "x".repeat(400) : `Review #${n}`,
    });
    made.add("s1", "work_next", nextShown(Array.from({ length: 20 }, (_, n) => step(n))));
    // A turn that named `none` says so with no step.
    made.add("s1", "work_next", nextShown([]));
    const lines = written.flatMap(({ notices: sent }) => sent as { parameters: object }[]);
    const [named, none] = lines.map(({ parameters }) => parameters as Record<string, string>);
    // A person reads `-` and Lervo `lervo`, never a person's `-` (pli_ea026e37); the line holds at
    // most 16 steps.
    expect(named!.next0).toBe(`${item} - agt_orin Review #0`);
    expect(named!.next2).toBe(`${item} agt_eren agt_orin Review #2`);
    expect(named!.next3).toBe(`${item} lervo agt_orin Review #3`);
    expect(named!.next4).toBe(`${item} agt_eren lervo Review #4`);
    expect(Object.keys(named!)).toHaveLength(16);
    // A long title is cut with an ellipsis where the link would refuse the value.
    expect(named!.next1).toHaveLength(NOTICE_VALUE_UNITS);
    expect(named!.next1!.endsWith("…")).toBe(true);
    expect(none).toEqual({});
    for (const message of written) expect(validateCoreLinkResponse(message)).toBe(true);
  });

  it("ride the session's next answer, once, for an app that did not ask", () => {
    const { made } = notices();
    made.add("s1", "work_call_unrecorded", undefined);
    expect(made.lines(undefined)).toEqual([]);
    expect(made.lines("s2")).toEqual([]);
    expect(made.lines("s1")).toMatchObject([{ content: { code: "work_call_unrecorded" } }]);
    expect(made.lines("s1")).toEqual([]);
  });

  it("carry no more than one message may, and drop none", () => {
    const { made, written, write } = notices();
    for (let n = 0; n < 40; n += 1) made.add(`s${n}`, "work_inactive", undefined);
    made.sendWith(write);
    expect(written.flatMap(({ notices: lines }) => lines as unknown[])).toHaveLength(40);
    for (const message of written) expect(validateCoreLinkResponse(message)).toBe(true);
  });

  it.each([
    ["256 characters", "가".repeat(256), 256],
    ["257 characters", "가".repeat(257), 256],
    ["emoji", "👩‍💻".repeat(200), NOTICE_VALUE_UNITS],
    ["a very long text", "글 ".repeat(100_000), 256],
  ])("hold no value the link cannot take: %s", (_name, text, most) => {
    const { made, written, write } = notices();
    made.sendWith(write);
    made.add("s1", "work_message_unsure", { text, message: `msg_${"a".repeat(24)}` });
    made.add("s1", "work_inactive", { reason: text });
    for (const message of written) expect(validateCoreLinkResponse(message)).toBe(true);
    const cut = noticeValue(text);
    expect(cut.length).toBeLessThanOrEqual(most);
    expect(Buffer.from(cut, "utf8").toString("utf8")).toBe(cut);
    expect(cut === text || cut.endsWith("…")).toBe(true);
  });
});
