// ADE motion, "Coming and going" and "Changing in place": an element that a view shows only
// sometimes, or swaps for another in place, either sits in
// `Presence`, which fades it in and out, or names the pattern of the motion catalog that governs
// it in a `{/* motion: <pattern> */}` comment just before it, or inside the braces of an attribute
// such as `trailing={/* motion: Finished status */ a ? <Dot /> : null}`. Nothing comes or goes
// without a decided motion. The ADE tests check that each named pattern is a row of the catalog.

const MOTION_COMMENT = /^\s*motion:\s*\S/u;
/**
 * `Presence`, or a component named for it that passes its children to one, such as `ViewPresence`
 * or a view's own `LinePresence`.
 */
const PRESENCE = /Presence$/u;
/**
 * Catalog rows whose motion must be built: a fade, a crossfade, or a moving space. A comment cannot
 * stand in for them on a conditional that shows or hides its element in one frame; the element sits
 * in `Presence` instead. On 2026-12-04 the audit found the working line's parts named "Working
 * status" while each came and went in one frame.
 */
const BUILT_ROWS = /^\s*motion:\s*(?:Working status|Coming and going|Changing in place)\s*$/u;

function isEmpty(node) {
  return (
    (node?.type === "Literal" && (node.value === null || node.value === false)) ||
    (node?.type === "Identifier" && node.name === "undefined")
  );
}

const isJsx = (node) => node?.type === "JSXElement" || node?.type === "JSXFragment";

/**
 * Whether an expression shows its content only sometimes, `a ? b : null` or `a && b`, or swaps
 * one element for another in place, `a ? <A /> : <B />` (ADE motion, "Changing in place").
 */
function isConditional(expression) {
  if (expression?.type === "ConditionalExpression")
    return (
      isEmpty(expression.consequent) ||
      isEmpty(expression.alternate) ||
      (isJsx(expression.consequent) && isJsx(expression.alternate))
    );
  return expression?.type === "LogicalExpression" && expression.operator === "&&";
}

/** Whether a conditional's shown branch is an element, as in `trailing={a ? <Dot /> : null}`. */
function showsElement(expression) {
  return expression.type === "ConditionalExpression"
    ? isJsx(expression.consequent) || isJsx(expression.alternate)
    : isJsx(expression.right);
}

function elementName(node) {
  const name = node?.openingElement?.name;
  return name?.type === "JSXIdentifier" ? name.name : null;
}

/** Whether `node` sits inside a `Presence` of the same markup, which fades what it holds. */
function insidePresence(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === "JSXElement" && PRESENCE.test(elementName(parent) ?? "")) return true;
    if (parent.type.includes("Function")) return false;
  }
  return false;
}

/** The sibling before `node` in its parent's children, skipping whitespace. */
function previousSibling(node) {
  const siblings = node.parent?.children ?? [];
  const index = siblings.indexOf(node);
  for (let at = index - 1; at >= 0; at -= 1) {
    const sibling = siblings[at];
    if (sibling.type === "JSXText" && sibling.value.trim() === "") continue;
    return sibling;
  }
  return null;
}

export const declaredMotionRule = {
  meta: {
    type: "problem",
    docs: { description: "Require a decided motion for every element a view shows sometimes." },
    messages: {
      unbuilt:
        "This element comes and goes in one frame, though its comment names a motion that fades it. Wrap it in <Presence>, or name the row that governs it.",
      remounted:
        "This element's key remounts it, so the old one disappears and the new one appears in one frame. Crossfade it in <Presence contentKey>, or keep both while the old one fades.",
      undecided:
        "This element comes and goes without a decided motion. Wrap it in <Presence>, or name its pattern from ADE motion in a {/* motion: <pattern> */} comment just before it.",
    },
    schema: [],
  },
  create(context) {
    const source = context.sourceCode;
    return {
      // A key on an element that no list renders exists only to remount it: the old element drops
      // out and the new one pops in, as the image viewer's image did (2026-12-04).
      JSXAttribute(node) {
        if (node.name.name !== "key" || node.parent.parent.type !== "JSXElement") return;
        // The presences themselves key their layers: that is how they keep the old one.
        if (/Presence\.tsx$/u.test(context.filename)) return;
        const element = node.parent.parent;
        const container = element.parent;
        if (container?.type !== "JSXElement" && container?.type !== "JSXFragment") return;
        if (insidePresence(element)) return;
        context.report({ node, messageId: "remounted" });
      },
      JSXExpressionContainer(node) {
        if (!isConditional(node.expression)) return;
        // Only a comment before the expression names its motion: one nested in a branch names that
        // branch's own element, never the conditional around it.
        const names = (container) =>
          source
            .getCommentsInside(container)
            .some(
              (comment) =>
                MOTION_COMMENT.test(comment.value) &&
                (container.expression.type === "JSXEmptyExpression" ||
                  comment.range[1] <= container.expression.range[0]),
            );
        if (node.parent?.type === "JSXAttribute") {
          if (showsElement(node.expression) && !names(node))
            context.report({ node, messageId: "undecided" });
          return;
        }
        if (node.parent?.type !== "JSXElement" && node.parent?.type !== "JSXFragment") return;
        if (PRESENCE.test(elementName(node.parent) ?? "") || names(node)) return;
        const previous = previousSibling(node);
        const declared =
          previous?.type === "JSXExpressionContainer" &&
          previous.expression.type === "JSXEmptyExpression" &&
          names(previous);
        if (!declared) {
          context.report({ node, messageId: "undecided" });
          return;
        }
        const built = source
          .getCommentsInside(previous)
          .some((comment) => BUILT_ROWS.test(comment.value));
        if (built && !insidePresence(node)) context.report({ node, messageId: "unbuilt" });
      },
    };
  },
};

/** The browser's calls that make a motion or read the ones an element has. */
const BROWSER_MOTIONS = new Set(["animate", "getAnimations"]);

/**
 * WebKit keeps a motion script made or read, with its element's whole tree, until script lets it
 * go, so one owner makes and reads them all: `packages/ui/src/motion/ended.ts` (pli_2e6bc861).
 */
export const metMotionRule = {
  meta: {
    type: "problem",
    docs: { description: "Make and read motions only where each one is let go once it is over." },
    messages: {
      unmet:
        "A motion script makes or reads stays in memory with its element until script lets it go. Read motions with motionsOf and make one with startMotion, both from @lervo/ui.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === "MemberExpression" && BROWSER_MOTIONS.has(callee.property.name))
          context.report({ node, messageId: "unmet" });
      },
    };
  },
};

export const adeMotionPlugin = {
  meta: { name: "lervo-ade-motion" },
  rules: { "declared-motion": declaredMotionRule, "met-motion": metMotionRule },
};
