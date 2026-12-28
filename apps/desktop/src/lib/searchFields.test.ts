import { globSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** The <input …> tags of a source file; a ">" inside {…} does not end one. */
function inputs(text: string): string[] {
  return [...text.matchAll(/<input\b/g)].map(({ index }) => {
    let depth = 0;
    for (let i = index; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      else if (text[i] === ">" && !depth) return text.slice(index, i);
    }
    return text.slice(index);
  });
}

it("macOS does not correct what is typed in a search field", () => {
  const files = globSync("src/**/*.{tsx,html}").filter((f) => !f.includes(".test."));
  const search = files.flatMap((f) => inputs(readFileSync(f, "utf8")).filter((tag) => /type="search"|[Ss]earch|Szukaj|Filtruj/.test(tag)).map((tag) => ({ f, tag })));
  expect(search.length).toBeGreaterThan(10);
  expect(search.filter(({ tag }) => !/autoCorrect="off"/.test(tag) || !/spellCheck=(?:\{false\}|"\{\{false\}\}")/.test(tag)).map(({ f }) => f)).toEqual([]);
});
