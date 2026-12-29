import { describe, expect, it } from "vitest";

import { callForms } from "../src/work-call-forms.js";

// pli_c4d9db32: what a running turn is told of a call when the whole does not fit its tool call.
const itemId = `pli_${"5".repeat(24)}`;
const first = `pli_${"1".repeat(24)}`;
const second = `pli_${"2".repeat(24)}`;
const text = "said\n\nFIRST\n\nSECOND\n\nresults";
const call = {
  itemId,
  text,
  ownerWords: [
    { origin: first, records: ["pli_a", "pli_b"], from: 6, to: 11 },
    { origin: second, records: ["pli_c"], from: 13, to: 19 },
  ],
  brief: "in brief",
};
const none = new Set<string>();
const line = (records: string, origin: string, why: string) =>
  `[Lervo room] The owner's words behind ${records} (${origin.replace("pli_", "msg_")}) are left out here: ${why}. Read them with \`lervo work list ${itemId}\`.`;
const room = "they do not fit beside this tool call";
const before = "this turn was shown them before";

describe("the forms of a call", () => {
  it("are the whole, the call without the owner's words, and the brief, the fullest first", () => {
    expect(callForms(call, none)).toEqual([
      { text, ownerWordsShown: [first, second], whole: true, tells: true },
      {
        text: `said\n\n${line("pli_a, pli_b", first, room)}\n\n${line("pli_c", second, room)}\n\nresults`,
        ownerWordsShown: [],
        whole: false,
        tells: true,
      },
      { text: "in brief", ownerWordsShown: [], whole: false, tells: false },
    ]);
  });

  it("leave out only the words the turn was shown before, and say that apart from the room", () => {
    const [fullest, without] = callForms(call, new Set([first]));
    expect(fullest).toEqual({
      text: `said\n\n${line("pli_a, pli_b", first, before)}\n\nSECOND\n\nresults`,
      ownerWordsShown: [second],
      whole: false,
      tells: true,
    });
    expect(without!.text).toContain(line("pli_a, pli_b", first, before));
    expect(without!.text).toContain(line("pli_c", second, room));
    expect(callForms(call, new Set([first, second]))).toHaveLength(2);
  });

  it("are the whole alone for an offer an older core wrote", () => {
    expect(callForms({ itemId, text }, none)).toEqual([
      { text, ownerWordsShown: [], whole: true, tells: true },
    ]);
  });
});
