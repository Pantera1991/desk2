# front-shots

Takes a picture of every state of a web page and says what changed between two commits. It knows nothing about the project: that comes in a description, which is only data. `apps/desktop/screens` is the first one.

```js
import { cli } from "@desk2/front-shots/cli";
cli(PROJECT, SCENES, "/path/of/the/repository");   // shoot, diff and wall
```

## The parts

| File | What it does |
| --- | --- |
| `project.mjs` | what a description holds (types), and `mistakes(project, scenes)`: what is wrong with it, in words, before anything is opened |
| `browser.mjs`, `server.mjs` | Chrome without a window and with an empty profile, and the built page on 127.0.0.1 |
| `still.js`, `still.css` | the clock that stands, the same "random" numbers, no animations. `settle(ms)` moves the clock and waits until the page stands |
| `pointer.js` | finds what a person would press by its name |
| `stage.mjs` | one page: opens a scene, does its steps, changes the variant, takes the picture |
| `shoot.mjs` | all scenes on a few pages at once, and the list of what was seen |
| `compare.mjs`, `report.mjs` | what differs, and a page and a list about it |
| `store.mjs` | builds the page of any commit, keeps pages and pictures, throws the old ones away |
| `wall.mjs` | all views on one page that needs no network |

## A description

`PROJECT` says how the page is built, which widths, languages and themes there are, and how each is switched on: by the size of the window (`window`), by what the system prefers (`scheme`), by attributes of `html` (`html`) or by a function of the page (`call`). `SCENES` is a list of pages with states:

```js
{ id: "cart", kind: "path", group: "paths", screen: "cart", at: "/cart", chain: true, states: [
  { name: "empty" },
  { name: "one thing", steps: [{ act: "click", target: "Add" }] },
  { name: "a code", steps: [{ act: "type", target: "Code", value: "SPRING" }, { act: "key", value: "Enter" }] },
] }
```

`target` is a label, a hint or a text, or `css:<selector> >> <text>`. A state starts where the one before it ended. A step that cannot be done is reported with the reason.

`handle` names an object that the page puts on `window` for the scenes: `start(setup)` begins a scene, e.g. with demo data, and `call` steps use its other functions. A page without one works too.

## Another module after every picture

`shoot({ inspect: { script, call } })` puts `script` into the page once and evaluates `call` after every picture, in the state and variant of that picture. What it gives (also as a promise) stands next to the picture:

```js
seen.states["cart / empty"].found["narrow-pl-dark"]
```

The same from the command line: `--inspect dist/front-check.js --call "window.__frontCheck.check()"`. The clock of the page stands, so `performance.now()` and timers inside the module do too: `await window.__still.settle(400)` moves them. On a long page (`tall`) the window is as high as the page then.

## Rules

- `src/` does not know any project. A test looks for names there.
- What a page looks like must depend only on its files. When two passes over the same commit differ, that is a fault of this package.
- Pictures stay outside the repository.
