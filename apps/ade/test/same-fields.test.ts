import { expect, it } from "vitest";

import { sameFields } from "../src/features/conversation/view/same-fields";

const row = { at: 3, queued: false, marks: { kind: "agent_message" } };

it("holds for records with the same values, whoever made them", () => {
  expect(sameFields({ ...row }, { ...row })).toBe(true);
  expect(sameFields(undefined, undefined)).toBe(true);
});

it("tells a value that changed, came, or went", () => {
  type Row = Partial<typeof row>;
  const { queued: _queued, ...less }: Row = row;
  expect(sameFields<Row>(row, { ...row, at: 4 })).toBe(false);
  expect(sameFields<Row>(less, row)).toBe(false);
  expect(sameFields<Row>(row, less)).toBe(false);
  expect(sameFields<Row>(row, undefined)).toBe(false);
  expect(sameFields<Row>(undefined, row)).toBe(false);
});

it("leaves out only the fields its caller compares", () => {
  const again = { ...row, marks: { ...row.marks } };
  expect(sameFields(row, again)).toBe(false);
  expect(sameFields(row, again, ["marks"])).toBe(true);
  expect(sameFields(row, { ...again, queued: true }, ["marks"])).toBe(false);
});
