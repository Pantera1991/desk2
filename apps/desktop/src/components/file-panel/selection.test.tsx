// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { formatSelection, readDomSelection } from "@/lib/sendSelection";
import { CodePreview } from "./CodePreview";

/** What the browser would give for a selection between two points. */
function select(from: Node, start: number, to: Node, end: number) {
  const range = document.createRange();
  range.setStart(from, start);
  range.setEnd(to, end);
  return readDomSelection({ rangeCount: 1, isCollapsed: false, getRangeAt: () => range, toString: () => range.toString() } as unknown as Selection);
}
const show = (html: string, path = "src/a.ts") => {
  document.body.innerHTML = `<div data-sel-path="${path}">${html}</div>`;
  return [...document.querySelectorAll<HTMLElement>("[data-sel-line]")];
};
const textIn = (el: Node): Node => (el.firstChild ? textIn(el.firstChild) : el);

describe("M-30: selected lines of a file", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("a whole line picked with three clicks is one line, though the selection ends in the next", () => {
    const lines = show('<pre><span data-sel-line="1"><span class="ln">1</span><span>one</span></span><span data-sel-line="2"><span class="ln">2</span><span>two</span></span></pre>');
    expect(select(textIn(lines[0]!.children[1]!), 0, lines[1]!, 0)).toEqual({ path: "src/a.ts", start: 1, end: 1, text: "one" });
    expect(select(textIn(lines[0]!.children[1]!), 0, textIn(lines[1]!.children[1]!), 0)).toMatchObject({ start: 1, end: 1 });
    expect(select(textIn(lines[0]!.children[1]!), 3, textIn(lines[1]!.children[1]!), 2)).toMatchObject({ start: 2, end: 2, text: "two" });
  });

  it("keeps an empty line between two picked ones", () => {
    const lines = show('<pre><span data-sel-line="1">one</span><span data-sel-line="2"></span><span data-sel-line="3">three</span></pre>');
    expect(select(textIn(lines[0]!), 1, textIn(lines[2]!), 2)).toEqual({ path: "src/a.ts", start: 1, end: 3, text: "one\n\nthree" });
  });

  it("the file tab beside a session has numbered lines, also inside a long comment", () => {
    const lines = show(renderToStaticMarkup(<CodePreview text={"/* a\nb */\nconst x = 1;\n"} />));
    expect(lines.map((l) => l.textContent)).toEqual(["/* a\n", "b */\n", "const x = 1;\n", ""]);
    expect(select(textIn(lines[1]!), 0, textIn(lines[2]!), 5)).toEqual({ path: "src/a.ts", start: 2, end: 3, text: "b */\nconst x = 1;" });
  });

  it("its changes have the numbers of the new file, and no headers", () => {
    const lines = show(renderToStaticMarkup(<CodePreview diff text={"--- a/a.ts\n+++ b/a.ts\n@@ -4,2 +4,2 @@\n-old\n+new\n same\n"} />));
    expect(select(lines[0]!.parentElement!, 0, lines[2]!, 1)).toEqual({ path: "src/a.ts", start: 4, end: 5, text: "-old\n+new\n same" });
  });

  it("the outline of a JSON file names only the path", () => {
    show('<div id="o">name desk</div>', "package.json");
    const text = textIn(document.getElementById("o")!);
    expect(formatSelection(select(text, 0, text, 9)!)).toBe("package.json\n```\nname desk\n```\n");
  });
});
