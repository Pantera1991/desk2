import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { acrossViews } from "../src/outside";
import { chromePath, openBrowser, openCase, runCheck } from "./browser";

describe.skipIf(!chromePath)("the same defect is one problem", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await openBrowser();
    page = await browser.newPage();
  });
  afterAll(() => browser?.close());

  const look = async (html: string, width = 1000) => {
    await openCase(page, { id: "keys", html, width, expect: [] });
    return (await runCheck(page)).problems;
  };

  test("one pale colour in many places", async () => {
    const problems = await look(`<header><span style="color:#aaa">Today</span></header><ul><li style="color:#aaa">First</li><li style="color:#aaa">Second</li></ul><table><tr><td class="x" style="color:#aaa">Third</td></tr></table>`);
    expect(problems).toHaveLength(1);
    expect(problems[0].numbers.places).toBe(4);
    expect(problems[0].rects).toHaveLength(4);
    expect(problems[0].say.pl).toContain("Takich miejsc jest 4.");
  });

  test("white text on two different backgrounds has two causes", async () => {
    const problems = await look(`<p style="background:#9ad;color:#fff">Blue</p><p style="background:#fc6;color:#fff">Yellow</p>`);
    expect(problems.map((p) => p.kind)).toEqual(["contrast", "contrast"]);
  });

  test("says that the page is still coming in, and leaves out what never ends", async () => {
    const style = "<style>@keyframes in{from{transform:translateY(40px)}}</style>";
    await openCase(page, { id: "settling", expect: [], html: `${style}<p style="animation:in 60s">Slow</p>` });
    expect((await runCheck(page)).settling).toBe(1);
    await openCase(page, { id: "settled", expect: [], html: `${style}<p style="animation:in 1s infinite">Pulse</p>` });
    expect((await runCheck(page)).settling).toBe(0);
  });

  test("another width and another text keep the key", async () => {
    const button = (text: string) => `<nav class="bar"><button class="save is-active" style="width:60px;white-space:nowrap;overflow:hidden">${text}</button></nav>`;
    const views = [];
    for (const [width, text] of [[1000, "Save all changes"], [700, "Zapisz wszystkie zmiany"], [400, "Alles jetzt speichern"]] as const) views.push({ view: width, problems: await look(button(text), width) });
    const seen = acrossViews(views);
    expect(seen).toHaveLength(1);
    expect(seen[0].views).toEqual([1000, 700, 400]);
  });

  test("the selector finds the element and nothing typed by a person leaks out", async () => {
    const problems = await look(`<div><p>a</p><p style="color:#aaa">Second</p></div><input aria-label="Card" value="4111 1111" style="color:#ccc"><textarea aria-label="Note" style="color:#ccc">my secret</textarea>
      <div contenteditable="true" style="color:#bbb"><p>private letter</p></div><div role="textbox" aria-label="Message" style="color:#bcb">private answer</div>`);
    expect(problems.length).toBeGreaterThanOrEqual(4);
    expect(await page.evaluate((s) => document.querySelector(s)?.textContent, problems[0].element!.selector)).toBeTruthy();
    expect(JSON.stringify(problems)).not.toMatch(/4111|secret|private/);
  });

  test("a text hidden from screen readers is reported without its words: it may copy a field that nobody sees", async () => {
    await openCase(page, { id: "copies", expect: [], html: `<div style="opacity:0;position:absolute"><input aria-label="Code" value="private 4711"></div><p aria-hidden="true" style="color:#aaa">private 4711</p>
      <textarea aria-label="Note" style="position:absolute;left:600px;top:300px;opacity:0">private note</textarea><p aria-hidden="true" style="color:#9aa">private <b>note</b></p>
      <p aria-hidden="true">jan.private.nowak</p><p aria-hidden="true">{{private}}</p>` });
    const report = await runCheck(page);
    expect(report.problems).toEqual([]);
    expect(report.review.map((p) => p.kind)).toEqual(["contrast", "contrast"]);
    expect(report.review[0].element!.selector).not.toBe("");
    expect(report.review[0].say.pl).toMatch(/^Tekst słabo widać na tle/);
    expect(JSON.stringify(report)).not.toMatch(/private|4711|note/);
  });

  test("nor does a part hidden from screen readers borrow a name from what is inside of it", async () => {
    const problems = await look(`<div style="opacity:0;position:absolute"><input aria-label="Code" value="private 4711"></div>
      <div aria-hidden="true" style="width:300px;height:80px;background:url(/missing.png)"><p>private 4711</p></div>
      <div aria-hidden="true" title="private 4711" style="width:1400px;height:20px;background:#cde"><span>private 4711</span></div>`);
    expect(problems.map((p) => p.kind).sort()).toEqual(["broken-image", "page-wide"]);
    expect(JSON.stringify(problems)).not.toMatch(/private|4711/);
  });

  test("code editors, terminals and names borrowed from a field give nothing away", async () => {
    const problems = await look(`<div class="monaco-editor"><div class="view-line" style="color:#bbb">private key</div></div><div class="xterm"><span style="color:#bcc">private token</span></div>
      <div id="letter" contenteditable="true">private letter</div><textarea id="note" aria-label="Note">private note</textarea><p id="around">Around <span role="textbox">private answer</span></p>
      <button aria-labelledby="letter" style="color:#ccb">1</button><button aria-labelledby="note" style="color:#cbb">2</button><button aria-labelledby="around" style="color:#cbc">3</button>`);
    expect(problems.filter((p) => p.kind === "contrast").length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(problems)).not.toContain("private");
  });
});
