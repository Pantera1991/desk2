// What the engine is told about a project. All of it is data: it can be written by hand, by an agent, or read from a file.

/**
 * @typedef {object} Project
 * @property {string} id
 * @property {string} name what a person calls it
 * @property {string} entry the address of the page, e.g. `/index.html`; `at` of a scene comes after its `#`, or replaces it when `routes` is "path"
 * @property {"hash" | "path"} [routes]
 * @property {string} [handle] a global object of the page: its `start(setup)` begins a scene, and `call` steps use the rest of it
 * @property {{ now: string, zone: string, locale: string }} clock the moment that every page believes it is
 * @property {Record<string, string>} [storage] what every scene finds in localStorage
 * @property {Axis[]} axes the ways to see one state. A variant is one value of each, joined with "-"
 * @property {string} home the variant that the steps run in
 * @property {string[]} usual the variants that are photographed when nobody asks for all of them; `home` comes last
 * @property {Source} source how a page of a commit is built
 * @property {{ name: string, env: string }} cache the folder for pages and pictures, and the variable that moves it
 * @property {{ shoot: string, diff: string, wall: string }} commands what a person types
 *
 * @typedef {object} Axis
 * @property {string} id
 * @property {string} name
 * @property {boolean} [still] a change of it moves nothing on the page, e.g. colours
 * @property {Record<string, Value>} values
 *
 * @typedef {object} Value one of `window`, `scheme`, `html` and `call`, or a few of them
 * @property {string} name
 * @property {[number, number]} [window] the size of the window
 * @property {"dark" | "light"} [scheme] what the system prefers
 * @property {Record<string, string>} [html] attributes of the `html` element
 * @property {[string, ...unknown[]]} [call] a function of the handle and what it is given
 *
 * @typedef {object} Source
 * @property {string[]} parts what the page is built from, as git understands it. Anything else cannot change how it looks
 * @property {string} [lay] a folder of today that goes over every commit, so both sides are asked for the same things
 * @property {string[]} [with] the files of `lay` that the page is built from
 * @property {string[]} [install] a command in the root of the project
 * @property {string} in where `build` runs
 * @property {string[]} build a command that puts the page into the folder named in the variable `out`
 * @property {string} out
 *
 * @typedef {object} Scene a page that is opened once, and the states that are reached on it
 * @property {string} id
 * @property {"screen" | "path"} kind
 * @property {string} group
 * @property {string} screen
 * @property {string} [at] the route
 * @property {unknown} [setup] what `start` of the handle gets
 * @property {Record<string, string>} [storage]
 * @property {Step[]} [before] what leads to the first state
 * @property {State[]} states
 * @property {boolean} [chain] a state that cannot be reached ends the scene: the ones after it start from it
 * @property {boolean} [tall] a long page is photographed whole
 * @property {number} [weight] how long it takes, next to the others
 *
 * @typedef {{ name: string, steps?: Step[] }} State
 *
 * @typedef {object} Step
 * @property {"open" | "click" | "hover" | "type" | "clear" | "key" | "call" | "wait"} act
 * @property {string} [target] a name on the page, `css:selector >> text`, a route, or a function of the handle
 * @property {unknown} [value] a text, keys like "Meta+a", ms, or what the function is given (a list)
 * @property {number} [nth]
 * @property {"left" | "right"} [button]
 * @property {number} [wait] ms of the clock of the page
 */

/** The parts of a step that have to be there. */
const ACTS = { open: ["target"], click: ["target"], hover: ["target"], type: ["value"], clear: ["target"], key: ["value"], call: ["target"], wait: ["value"] };
export const KINDS = Object.keys(ACTS);

/** Every variant there is; the one that the steps run in comes last. */
export function allVariants({ axes, home }) {
  const all = axes.reduce((list, axis) => list.flatMap((v) => Object.keys(axis.values).map((value) => [...v, value])), [[]]).map((v) => v.join("-"));
  return [...all.filter((v) => v !== home), home];
}

/** `narrow-pl-dark` as `[[axis, "narrow", value], ...]`. */
export const partsOf = (variant, { axes }) => variant.split("-").map((value, i) => [axes[i], value, axes[i].values[value]]);

/** The same for a person: `Wąskie, Polski, Ciemny`. */
export const nameOf = (variant, project) => partsOf(variant, project).map(([, value, about]) => about?.name ?? value).join(", ");

/** What is wrong with a description, in words. Nothing is run. */
export function mistakes(project, scenes) {
  const out = [];
  const known = new Set(allVariants(project));
  for (const v of [project.home, ...project.usual]) if (!known.has(v)) out.push(`there is no variant "${v}"`);
  if (project.usual.at(-1) !== project.home) out.push(`the last of the usual variants has to be "${project.home}"`);
  if (!partsOf(project.home, project).some(([, , about]) => about?.window)) out.push("no axis says how big the window is");
  for (const axis of project.axes) for (const value of Object.keys(axis.values)) if (value.includes("-")) out.push(`"${value}" of ${axis.id} has a "-"`);
  const ids = new Set();
  for (const scene of scenes) {
    if (ids.has(scene.id)) out.push(`two scenes are called "${scene.id}"`);
    ids.add(scene.id);
    if (!scene.states?.length) out.push(`${scene.id}: has no states`);
    const names = new Set();
    for (const { name, steps = [] } of [{ name: "before", steps: scene.before }, ...(scene.states ?? [])]) {
      if (names.has(name)) out.push(`${scene.id}: two states are called "${name}"`);
      names.add(name);
      for (const step of steps) {
        const needs = ACTS[step.act];
        if (!needs) out.push(`${scene.id} / ${name}: there is no step "${step.act}"`);
        else for (const part of needs) if (step[part] === undefined) out.push(`${scene.id} / ${name}: "${step.act}" needs ${part}`);
      }
    }
  }
  if (JSON.stringify(JSON.parse(JSON.stringify([project, scenes]))) !== JSON.stringify([project, scenes]) || holdsCode([project, scenes])) out.push("the description holds something that is not data");
  return out;
}

const holdsCode = (value) => typeof value === "function" || (value !== null && typeof value === "object" && Object.values(value).some(holdsCode));
