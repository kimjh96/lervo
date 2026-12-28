import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { everyMessage } from "./every-message";

const line = (code: string, parameters: Record<string, string>): ConversationItem => ({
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
      createElement(ConversationItemView, { item }),
    ),
  );
const conflict = {
  agent: "Ciel",
  path: "src/retry.ts",
  code: "path_leased",
  holder: "Arin",
  workspace: "wsp_a",
};

describe("the claim lines", () => {
  it("names the holder alone when its conversation is not listed, and the code when no one holds it", () => {
    expect(render(line("claim_conflict", conflict))).toContain(
      ">src/retry.ts</code> · Arin holds it</p>",
    );
    expect(
      render(line("claim_conflict", { ...conflict, holder: "", code: "outside_responsibility" })),
    ).toMatch(
      />outside_responsibility: Ciel was stopped at <code[^>]*>src\/retry\.ts<\/code><\/p>/u,
    );
  });

  it("names a turn's unresolved paths with their holders, then counts the rest", () => {
    expect(
      render(
        line("claim_unresolved", {
          path: "src/a.ts",
          code: "path_leased",
          holder: "Arin",
          workspace: "wsp_a",
        }),
      ),
    ).toContain(">src/a.ts</code> stays unresolved · Arin holds it</p>");
    expect(
      render(
        line("claim_unresolved", {
          path: "src/c.ts",
          code: "path_outside_workspace",
          holder: "",
          workspace: "",
        }),
      ),
    ).toMatch(/>path_outside_workspace: <code[^>]*>src\/c\.ts<\/code> stays unresolved<\/p>/u);
    expect(render(line("claim_unresolved_more", { count: "1" }))).toContain(
      "1 more path stays unresolved",
    );
    expect(render(line("claim_unresolved_more", { count: "4" }))).toContain(
      "4 more paths stay unresolved",
    );
  });

  it("says when Lervo could not check a path in time, never naming the bare code", () => {
    const unverified = { ...conflict, holder: "", code: "claim_unverified" };
    expect(render(line("claim_conflict", unverified))).toContain(
      ">src/retry.ts</code> · Lervo could not check it in time</p>",
    );
    expect(render(line("claim_unresolved", { ...unverified, workspace: "" }))).toContain(
      ">src/retry.ts</code> stays unresolved · Lervo could not check it in time</p>",
    );
    expect(render(line("claim_conflict", unverified))).not.toContain("claim_unverified");
  });

  it("says once a turn that its claims wait for its end", () => {
    expect(render(line("claim_deferred", { code: "workforce_busy" }))).toContain(
      "Lervo checks this turn&#x27;s claims at its end (workforce_busy)",
    );
  });
});
