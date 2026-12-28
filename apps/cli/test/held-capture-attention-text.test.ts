// pli_982f079f: a held item says when it is removed, whatever it is held for, so none goes unseen.
import type { HeldCapture } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { heldCaptureText } from "../src/held-capture-attention-text.js";

const entry = (kind: HeldCapture["kind"], extra: Partial<HeldCapture> = {}): HeldCapture => ({
  captureId: `kcap_${"a".repeat(24)}`,
  kind,
  source: "conversation",
  title: "One writer",
  statement: "One host writes.",
  subjectKey: null,
  summaryHash: `sha256:${"a".repeat(64)}`,
  capturedAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});

it.each(["decision", "cross_check_disagreement", "owner_words_unmatched"] as const)(
  "names the removal date of a held %s only once it has one",
  (kind) => {
    const heldKind = kind === "decision" ? "decision" : "cross_check_disagreement";
    const removeAfter = "2026-12-31T00:00:00.000Z";
    expect(heldCaptureText(entry(kind, { removeAfter }), heldKind)).toContain("2026-12-31");
    expect(heldCaptureText(entry(kind), heldKind)).not.toContain("removed on");
  },
);
