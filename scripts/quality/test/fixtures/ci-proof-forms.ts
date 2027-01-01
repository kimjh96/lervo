// Every form in which a function gets its name. `runForms` runs each one but `never`.
type Value = { readonly value: number };

function declared(run: () => number): number {
  return run();
}
const arrow = () => 1;
const expression = function () {
  return 1;
};
const own = function named() {
  return 1;
};
class Shape {
  size = 1;
  handler = () => this.size;
  static made = new Set<string>();
  static {
    Shape.made.add("static");
  }
  #hidden() {
    return this.size;
  }
  constructor(readonly extra: number) {
    this.size += extra;
  }
  get area() {
    return this.#hidden();
  }
  set area(value: number) {
    this.size = value;
  }
  method({ value }: Value) {
    return value;
  }
  static create() {
    return new Shape(1);
  }
}
const Unnamed = class {
  constructor(readonly value: number) {}
};
const table = {
  short() {
    return 1;
  },
  long: () => 1,
  "with-dash": () => 1,
  async later() {
    return 1;
  },
  *each() {
    yield 1;
  },
  ["comp" + "uted"]: () => 1,
};

/** Esbuild renames the inner function, which hides the outer one. */
function shadow() {
  const arrow = () => 2;
  return arrow();
}

export function never() {
  return 0;
}

export async function runForms(): Promise<number> {
  const shape = Shape.create();
  shape.area = 2;
  let total = [1, 2].map((value) => value + 1).length;
  total += declared(() => arrow() + expression() + own() + shadow());
  total += shape.area + shape.handler() + shape.method(new Unnamed(1));
  total += table.short() + table.long() + table["with-dash"]() + (await table.later());
  total += [...table.each()].length + (table as Record<string, () => number>).computed!();
  return total;
}
