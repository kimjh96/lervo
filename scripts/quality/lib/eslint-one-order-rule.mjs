// ADR-1178: what a process orders or folds by its own locale differs between two processes of one
// Mac, so a hash, a stored text, or a generated file made from it does too.
const CASE_METHODS = new Set(["toLocaleLowerCase", "toLocaleUpperCase"]);

function namesNoLocale(argument) {
  return (
    argument === undefined || (argument.type === "Identifier" && argument.name === "undefined")
  );
}

function isCollator(callee) {
  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Intl" &&
    callee.property.name === "Collator"
  );
}

export const nameTheLocaleRule = {
  meta: {
    type: "problem",
    docs: { description: "Refuse an order or a letter case that follows the process's locale." },
    schema: [],
    messages: {
      order:
        "This order follows the locale of the process. Use inOneOrder from @lervo/name-order-contract (packages/name-order-contract/src/index.mjs in a script), or name the locale.",
      letterCase:
        "This letter case follows the locale of the process. Use {{plain}}(), or name the locale.",
    },
  },
  create(context) {
    function checkCollator(node) {
      if (isCollator(node.callee) && namesNoLocale(node.arguments[0]))
        context.report({ node, messageId: "order" });
    }
    return {
      NewExpression: checkCollator,
      CallExpression(node) {
        checkCollator(node);
        if (node.callee.type !== "MemberExpression" || node.callee.computed) return;
        const method = node.callee.property.name;
        if (method === "localeCompare" && namesNoLocale(node.arguments[1]))
          context.report({ node, messageId: "order" });
        if (CASE_METHODS.has(method) && namesNoLocale(node.arguments[0]))
          context.report({
            node,
            messageId: "letterCase",
            data: { plain: method.replace("Locale", "") },
          });
      },
    };
  },
};

export const oneOrderPlugin = {
  meta: { name: "lervo-one-order" },
  rules: { "name-the-locale": nameTheLocaleRule },
};
