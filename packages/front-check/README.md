# front-check

Finds visual defects on any web page, without AI. One file, no dependencies at run time; it does not know who drives the browser.

```sh
node build.mjs   # writes dist/front-check.js
```

## How to use it

1. Inject `dist/front-check.js` into the page (`Runtime.evaluate` over CDP, or a webview). It adds `globalThis.__frontCheck`.
2. Call `check({ touch, waitedMs, skip })`. `touch` turns on the rules for fingers, `waitedMs` is the time since the page or the route was opened (a page counts as still loading only after a while), `skip` leaves kinds out.
3. While `settling` is above 0, things are still coming in with an animation and were left out: wait a moment and check again, for 3 seconds at most. Then call it twice, about 400 ms apart, and pass both reports to `steady(before, after)`. Only what stayed in its place is left, so things that a script moves do not count.
4. After many views (screens, widths, themes) call `acrossViews([{ view, problems }])`: the same defect becomes one problem with a list of views.
5. The driver sees errors of the page, failed requests and clicks that do nothing, the page does not. `fromError`, `fromRequest` and `fromDeadClick` turn them into the same format. The first two leave out passwords and the query of an address.

A frame from another origin cannot be read from outside: inject the file into that frame too.

## What comes back

`problems` are certain enough to show to a person. `review` holds what numbers cannot settle, for example text on a photo or a pale text with `aria-hidden`, which may be a decoration: let AI or a person look at it first.

The kinds are those of `FrontKind` in `packages/protocol/src/front.ts`. `squashed` is not there yet, and nothing here looks for `odd-one`.

Every problem has a kind, a severity, rectangles on the page, the element (selector and visible text), numbers, a sentence in Polish and in English, and a `key`. The key has no texts and no order numbers, so the same defect gets the same key on every view. A pale colour is one problem however many texts use it. What a person has typed never goes into the report. A text with `aria-hidden` may be a copy of it, so such a text is reported without its words, only with its place and selector.

## axe-core

axe-core is only a yardstick here (`node test/axe.ts <list.json>`), not a part of the module. It checks names, contrast and touch targets well, but it is large, several times slower for these three rules than this module for everything, and it does not look for cut, overlapping or unreachable content.

## Tests

`pnpm test` opens the pages from `test/cases.ts` in an installed Chrome without a window and with an empty profile. Without Chrome these tests are skipped.

- `node test/try.ts [part of a case id]`: the same pages without the test runner.
- `node test/look.ts <list.json> <folder>`: runs over real pages and draws sheets with a picture of every problem, so that a person can judge each one.

A new rule needs both kinds of cases: the defect, and the thing that looks like it and is right.
