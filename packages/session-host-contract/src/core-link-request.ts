/** The shape every core-link request shares: its kind and its `id`. */
export const requestIdSchema = { type: "integer", minimum: 1 } as const;

export function request<
  const Title extends string,
  const Kind extends string,
  const Properties extends Record<string, unknown>,
  const Required extends readonly string[],
>(title: Title, kind: Kind, properties: Properties, required: Required) {
  return {
    title,
    type: "object",
    additionalProperties: false,
    required: ["kind", "id", ...required],
    properties: { kind: { type: "string", enum: [kind] }, id: requestIdSchema, ...properties },
  } as const;
}
