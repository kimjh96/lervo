import { expect, it } from "vitest";
import { coordinateDataValidatorIds } from "../../../packages/schemas/scripts/coordinate-data-validators.mjs";

function schema() {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    oneOf: [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34, 35,
    ].map((version) => ({
      type: "object",
      required: ["selectedEventSchemaVersion"],
      properties: { selectedEventSchemaVersion: { type: "integer", const: version } },
    })),
  };
}

it("refuses a branch set unless required discriminator values prove exclusivity", () => {
  for (const change of [
    (value) => {
      value.additionalProperties = false;
    },
    (value) => {
      value.oneOf.pop();
    },
    (value) => {
      value.oneOf[0].required = [];
    },
    (value) => {
      value.oneOf[0].properties.selectedEventSchemaVersion.type = "string";
    },
    (value) => {
      value.oneOf[0].properties.selectedEventSchemaVersion.const = 2;
    },
    (value) => {
      value.oneOf[0].type = "array";
    },
  ]) {
    const value = schema();
    change(value);
    expect(() =>
      coordinateDataValidatorIds(
        {
          addSchema() {
            throw new Error("must not compile");
          },
        },
        value,
      ),
    ).toThrow("schema_coordinate_discriminator_invalid");
  }
});

it("compiles every selected writer discriminator through schema 35", () => {
  const ids = coordinateDataValidatorIds({ addSchema() {} }, schema());
  expect(Object.keys(ids)).toEqual([
    "v1",
    "v2",
    "v3",
    "v4",
    "v5",
    "v6",
    "v7",
    "v8",
    "v9",
    "v10",
    "v11",
    "v12",
    "v13",
    "v14",
    "v15",
    "v16",
    "v17",
    "v18",
    "v19",
    "v20",
    "v21",
    "v22",
    "v23",
    "v24",
    "v25",
    "v26",
    "v27",
    "v28",
    "v29",
    "v30",
    "v31",
    "v32",
    "v33",
    "v34",
    "v35",
  ]);
});
