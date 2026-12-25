import { validateSchema } from "./validate.js";

/** Ordinary package consumers check every version; built runtimes check only the named one. */
export default function validateCoordinateData(value: unknown): boolean {
  return validateSchema("eventWriterCoordinate", value).valid;
}
