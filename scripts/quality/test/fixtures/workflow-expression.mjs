/**
 * Evaluates the small GitHub Actions expression subset that workflow tests use for job and step
 * conditions: context lookups with the `*` filter, string and number literals, `==`, `!=`, `!`,
 * `&&`, `||`, parentheses, `contains`, `toJSON`, and status functions supplied by the caller.
 * Missing context values compare as empty strings, and values of different types as numbers.
 */
const TOKEN =
  /\s*('(?:[^']|'')*'|&&|\|\||==|!=|!|\(|\)|,|\d+|[A-Za-z_][\w-]*(?:\.[\w-]+)*\(\)|[A-Za-z_][\w-]*(?:\.(?:[\w-]+|\*))*)/uy;

const BUILT_IN = {
  contains: (search, item) =>
    Array.isArray(search) ? search.includes(item) : String(search).includes(String(item)),
  toJSON: (value) => JSON.stringify(value, null, 2),
};

function tokenize(source) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.trimEnd().length) {
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`Unsupported expression at ${start}: ${source}`);
    tokens.push(match[1]);
  }
  return tokens;
}

const truthy = (value) => value !== "" && value !== false && value !== null && value !== undefined;
const equal = (left, right) =>
  typeof left === typeof right ? left === right : Number(left) === Number(right);

/** The value at `path`; after a `*`, the rest of the path is read from every item. */
function lookup(value, [key, ...rest]) {
  if (key === undefined) return value;
  if (key === "*") return Object.values(value ?? {}).map((item) => lookup(item, rest));
  return lookup(value?.[key], rest);
}
const unwrap = (expression) =>
  String(expression)
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/u, "$1");

export function evaluateWorkflowValue(expression, context) {
  const tokens = tokenize(unwrap(expression));
  let position = 0;
  const peek = () => tokens[position];
  const next = () => tokens[position++];
  function primary() {
    const token = next();
    if (token === "(") {
      const value = disjunction();
      if (next() !== ")") throw new Error("Unbalanced parentheses");
      return value;
    }
    if (token === "!") return !truthy(primary());
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (token.endsWith("()")) return context.functions[token.slice(0, -2)]();
    if (/^\d/u.test(token)) return Number(token);
    if (peek() === "(") return BUILT_IN[token](...callArguments());
    return lookup(context, token.split(".")) ?? "";
  }
  function callArguments() {
    const values = [];
    do {
      next();
      values.push(disjunction());
    } while (peek() === ",");
    if (next() !== ")") throw new Error("Unbalanced parentheses");
    return values;
  }
  function comparison() {
    let left = primary();
    while (peek() === "==" || peek() === "!=") {
      const operator = next();
      const right = primary();
      left = operator === "==" ? equal(left, right) : !equal(left, right);
    }
    return left;
  }
  function conjunction() {
    let left = comparison();
    while (peek() === "&&") {
      next();
      const right = comparison();
      left = truthy(left) ? right : left;
    }
    return left;
  }
  function disjunction() {
    let left = conjunction();
    while (peek() === "||") {
      next();
      const right = conjunction();
      left = truthy(left) ? left : right;
    }
    return left;
  }
  const value = disjunction();
  if (position !== tokens.length) throw new Error(`Unexpected token ${peek()}`);
  return value;
}

/** Whether a job or step runs; without a status function GitHub requires earlier success. */
export function workflowConditionHolds(condition, context, { earlierSucceeded = true } = {}) {
  if (condition === undefined) return earlierSucceeded;
  const explicitStatus = /\b(?:success|failure|cancelled|always)\(\)/u.test(String(condition));
  return (explicitStatus || earlierSucceeded) && truthy(evaluateWorkflowValue(condition, context));
}
