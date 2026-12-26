import { describe, expect, test } from "vitest";
import { acrossViews, fromDeadClick, fromError, fromRequest, steady } from "../src/outside";
import type { Report } from "../src/types";

describe("errors of scripts", () => {
  test("has the same shape as what the page check finds", () => {
    const problem = fromError({ message: "Uncaught TypeError: Cannot read properties of null (reading 'name')", source: "https://shop.test/app.js", line: 12 });
    expect(problem).toMatchObject({ kind: "js-error", severity: "high", element: null, rects: [], numbers: { message: "TypeError: Cannot read properties of null (reading 'name')", source: "shop.test/app.js", line: 12 } });
    expect(problem.say.pl).toContain("Na stronie wystąpił błąd programu");
  });

  test("the same error with another number is the same problem", () => {
    expect(fromError({ message: "Order 1024 not found" }).key).toBe(fromError({ message: "Order 77 not found" }).key);
  });

  test("keeps keys and names from addresses out of the report", () => {
    const problem = fromError({ message: "Failed to load https://user:pass@api.shop.test/orders?token=s3cret#x now", source: "https://shop.test/app.js?key=s3cret" });
    expect(JSON.stringify(problem)).not.toMatch(/s3cret|pass|user/);
    expect(problem.numbers.message).toBe("Failed to load api.shop.test/orders now");
  });
});

describe("failed requests", () => {
  test("says which address and what the server answered", () => {
    const problem = fromRequest({ url: "https://user:pass@shop.test/api/orders/1024?token=s3cret", status: 500 });
    expect(problem).toMatchObject({ kind: "request-failed", severity: "high", numbers: { address: "shop.test/api/orders/1024", status: 500, method: "GET" } });
    expect(JSON.stringify(problem)).not.toMatch(/s3cret|pass/);
  });

  test("leaves alone what is not a defect", () => {
    expect(fromRequest({ url: "https://shop.test/a", status: 304 })).toBeNull();
    expect(fromRequest({ url: "https://shop.test/a", error: "net::ERR_ABORTED" })).toBeNull();
    expect(fromRequest({ url: "https://shop.test/favicon.ico", status: 404 })).toBeNull();
    expect(fromRequest({ url: "https://shop.test/sofa.png", status: 404, type: "Image" })).toBeNull();
  });

  test("no answer at all is a problem", () => {
    expect(fromRequest({ url: "https://shop.test/api", error: "net::ERR_CONNECTION_REFUSED" })?.say.en).toContain("no answer");
  });
});

describe("clicks that do nothing", () => {
  const save = { slot: "div.bar>button.save", selector: "div.bar > button.save:nth-of-type(2)", text: "Dodaj do koszyka", rect: { x: 10, y: 20, width: 120, height: 40 } };

  test("says which button it was, in both languages", () => {
    const problem = fromDeadClick(save);
    expect(problem).toMatchObject({ kind: "dead-click", severity: "medium", key: "dead-click|div.bar>button.save", rects: [save.rect], element: { selector: save.selector, text: save.text } });
    expect(problem.say).toEqual({ pl: "Kliknięcie „Dodaj do koszyka” nic nie robi.", en: "Clicking “Dodaj do koszyka” does nothing." });
  });

  test("something that lies on the button is another defect, and a certain one", () => {
    const problem = fromDeadClick({ ...save, coveredBy: "div.overlay" });
    expect(problem).toMatchObject({ severity: "high", key: "dead-click|covered|div.bar>button.save", numbers: { cover: "div.overlay" } });
    expect(problem.say.pl).toBe("Kliknięcie „Dodaj do koszyka” nic nie robi, bo leży na nim coś innego (div.overlay).");
    expect(problem.say.en).toBe("Clicking “Dodaj do koszyka” does nothing, because something else lies on it (div.overlay).");
  });

  test("another language, place and row keep the key; another button has its own", () => {
    const row = (n: number, text: string) => fromDeadClick({ selector: `ul > li:nth-of-type(${n}) > button`, text, rect: { x: n, y: n, width: 9, height: 9 } }).key;
    expect(row(3, "Remove")).toBe(row(12, "Usuń"));
    expect(fromDeadClick({ ...save, slot: "div.bar>button.remove" }).key).not.toBe(fromDeadClick(save).key);
  });

  test("a button without a name still gets a whole sentence", () => {
    const problem = fromDeadClick({ selector: "button.x" });
    expect(problem).toMatchObject({ rects: [], element: { selector: "button.x", text: "" } });
    expect(problem.say).toEqual({ pl: "Kliknięcie w ten element nic nie robi.", en: "Clicking this element does nothing." });
  });

  test("a long label is shortened like everywhere else", () => {
    expect(fromDeadClick({ selector: "a", text: `Read\n  ${"more ".repeat(40)}` }).element!.text).toMatch(/^Read more .{40,50}…$/);
  });
});

test("what a script was just moving is not a problem", () => {
  const report = (x: number): Report => ({ problems: [{ ...fromError({ message: "x" }), kind: "text-cut", key: "text-cut|a", rects: [{ x, y: 10, width: 90, height: 20 }] }], review: [], settling: 0, ms: 1, view: { width: 1, height: 1, pageWidth: 1, pageHeight: 1 } });
  expect(steady(report(100), report(160)).problems).toEqual([]);
  expect(steady(report(100), report(100)).problems).toHaveLength(1);
});

test("one defect on many views is one problem", () => {
  const problem = fromError({ message: "Boom" });
  const seen = acrossViews([{ view: "start 800", problems: [problem] }, { view: "start 1280", problems: [problem] }]);
  expect(seen).toEqual([{ problem, views: ["start 800", "start 1280"] }]);
});
