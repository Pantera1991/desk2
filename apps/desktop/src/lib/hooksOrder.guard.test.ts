import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

/**
 * React counts the hooks of a component on every render. A hook below an early
 * return, or inside a condition, changes that count and takes the whole window
 * down ("Rendered more hooks than during the previous render"). Tests that hand
 * a component its data at once never see it, so this reads the code instead.
 */

const HOOK = /^use[A-Z]/;

function hookName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return HOOK.test(callee.text) ? callee.text : null;
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "React") {
    return HOOK.test(callee.name.text) ? callee.name.text : null;
  }
  return null;
}

/** Only components and hooks count: a plain function may call something named "useAccount" whenever it likes. */
function rendersOrHooks(fn: ts.FunctionLikeDeclaration): boolean {
  const own = fn.name && ts.isIdentifier(fn.name) ? fn.name.text : null;
  let at: ts.Node = fn.parent;
  while (ts.isCallExpression(at) || ts.isParenthesizedExpression(at) || ts.isAsExpression(at)) {
    // memo(() => …), forwardRef((props, ref) => …)
    if (ts.isCallExpression(at) && /(^|\.)(memo|forwardRef)$/.test(at.expression.getText())) return true;
    at = at.parent;
  }
  const given = ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) ? at.name.text : null;
  const name = own ?? given;
  return name !== null && (/^[A-Z]/.test(name) || HOOK.test(name));
}

function conditional(node: ts.Node, stop: ts.Node): boolean {
  for (let child = node, at = node.parent; at && child !== stop; child = at, at = at.parent) {
    if (ts.isIfStatement(at) && child !== at.expression) return true;
    if (ts.isConditionalExpression(at) && child !== at.condition) return true;
    if (ts.isCaseOrDefaultClause(at)) return true;
    if (ts.isIterationStatement(at, false)) return true;
    if (
      ts.isBinaryExpression(at) && child === at.right &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(at.operatorToken.kind)
    ) return true;
  }
  return false;
}

function hooksOutOfOrder(text: string, name: string): string[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const line = (at: ts.Node) => file.getLineAndCharacterOfPosition(at.getStart(file)).line + 1;

  const check = (fn: ts.FunctionLikeDeclaration) => {
    const body = fn.body;
    if (!body || !rendersOrHooks(fn)) return;
    let left: number | null = null;
    const walk = (node: ts.Node) => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) {
        const hook = hookName(node);
        if (hook && conditional(node, body)) found.push(`${name}:${line(node)} ${hook} inside a condition or a loop`);
        else if (hook && left !== null) found.push(`${name}:${line(node)} ${hook} below the return in line ${left}`);
      }
      ts.forEachChild(node, walk);
      // The value of a return may itself call a hook, so it counts only from here on.
      if (ts.isReturnStatement(node) && left === null) left = line(node);
    };
    ts.forEachChild(body, walk);
  };

  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && "body" in node) check(node as ts.FunctionLikeDeclaration);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const sources = (dir: URL): URL[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory()
      ? f.name === "node_modules" ? [] : sources(new URL(`${f.name}/`, dir))
      : /\.tsx?$/.test(f.name) && !/\.(test|d)\.tsx?$/.test(f.name) ? [new URL(f.name, dir)] : []);

it("finds a hook that a render can skip", () => {
  expect(hooksOutOfOrder("function Card() { const a = useView(); if (!a) return null; const b = useRef(1); return <p>{b.current}</p>; }", "a.tsx"))
    .toEqual(["a.tsx:1 useRef below the return in line 1"]);
  expect(hooksOutOfOrder("const Card = memo(({ on }: P) => { if (on) { useEffect(() => {}); } return on ? useA() : null; });", "b.tsx"))
    .toEqual(["b.tsx:1 useEffect inside a condition or a loop", "b.tsx:1 useA inside a condition or a loop"]);
  expect(hooksOutOfOrder("export function useOne(x: X) { return x && React.useMemo(() => 1, []); }", "c.ts"))
    .toEqual(["c.ts:1 useMemo inside a condition or a loop"]);
});

it("leaves alone what every render reaches", () => {
  expect(hooksOutOfOrder("function Card() { const a = useMemo(() => { if (x) return 1; return 2; }, []); useEffect(() => { if (a) return; go(); }); return useB(a); }", "a.tsx")).toEqual([]);
  expect(hooksOutOfOrder("function pick(id: string) { if (!id) return; useAccount(id); }", "b.ts")).toEqual([]);
});

/**
 * `core ? null : useChats()`: a mounted component always has ChatsCoreContext (the app) or never has it (some
 * tests), so the count of its hooks stays the same.
 */
const SAFE = [/\/components\/(BackgroundPanel|workStatus)\.tsx:\d+ useChats inside a condition/];

it("no component of the app or the phone skips a hook", () => {
  const broken = ["../", "../../../mobile/src/"].flatMap((dir) =>
    sources(new URL(dir, import.meta.url)).flatMap((f) => {
      const text = readFileSync(f, "utf8");
      return /\buse[A-Z]\w*\s*[(<]/.test(text) ? hooksOutOfOrder(text, f.pathname.split("/apps/").pop() ?? f.pathname) : [];
    }));
  expect(broken.filter((b) => !SAFE.some((safe) => safe.test(b)))).toEqual([]);
}, 60_000);
