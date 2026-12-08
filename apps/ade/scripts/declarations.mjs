// A rule's declarations, read as CSS reads them, for the stylesheet checks that ask what a rule
// declares. Each declaration is its property and its value, split on the semicolons that no
// parentheses or quotes hold. A custom property such as `--x-position: fixed` is a value kept for a
// `var()`, not the property its name ends in, so a check that names a property reads only that
// property, never a custom one whose name ends the same way (pli_13eac43c).
import { splitOutside } from "./selectors.mjs";

/**
 * A rule body's declarations as `[property, value, important]`. A standard property is read in
 * lower case, a custom one as written, since its name is case-sensitive. A declaration marked
 * `!important` sets the same value, so the mark is read off the value; `important` keeps it for a
 * check that asks which of several declarations wins.
 */
export const declarations = (body) =>
  splitOutside(body, /;/u)
    .map((declaration) =>
      /^([\w-]+)\s*:\s*([\s\S]*?)\s*(!\s*important\s*)?$/iu.exec(declaration.trim()),
    )
    .filter((match) => match !== null)
    .map(([, property, value, important]) => [
      property.startsWith("--") ? property : property.toLowerCase(),
      value,
      important !== undefined,
    ]);

/** The values a rule body declares for one property, in their order. */
export const valuesOf = (body, property) =>
  declarations(body)
    .filter(([name]) => name === property)
    .map(([, value]) => value);

/** Whether a rule body declares one of `properties` with a value that `value` matches. */
export const declares = (body, properties, value = /[\s\S]/u) =>
  declarations(body).some(
    ([name, carried]) => [properties].flat().includes(name) && value.test(carried),
  );
