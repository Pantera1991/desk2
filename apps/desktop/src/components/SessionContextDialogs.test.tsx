// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContextTarget } from "@/lib/contextMenu";
import type { TFn } from "@/state/prefs";
import { SessionContextDialogs } from "./SessionContextMenu";

const target: ContextTarget = { kind: "project", id: "/p/crm", path: "/p/crm", projectPath: "/p/crm", name: "crm", live: true, slept: false };
let root: Root;
const show = async (colors: Record<string, number>, own: { projectColors?: Record<string, string>; projectIcons?: Record<string, string> } = {}, of = target) => {
  const onSaveEdit = vi.fn();
  await act(async () => root.render(
    <SessionContextDialogs kind="edit" target={of} layout={{ colors, ...own }} t={((key: string) => key) as TFn} onCancel={() => {}} onSaveEdit={onSaveEdit} onSaveGroup={() => {}} />,
  ));
  return onSaveEdit;
};
// The window is a portal: it stands in the body, not in the root.
const buttons = () => [...document.querySelectorAll("button")];
const group = (name: string) => document.querySelector(`[role=group][aria-label="${name}"]`);
const pressed = (name = "ctx.editColor") => [...(group(name)?.querySelectorAll("[aria-pressed=true]") ?? [])].map((b) => b.getAttribute("aria-label"));
const write = (field: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const hex = () => document.querySelector<HTMLInputElement>(".se-ctx-hex")!;
const saveButton = () => buttons().find((b) => b.textContent === "ctx.editSave")!;
const click = (name: string) => act(async () => buttons().find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it("opens with the saved color and keeps it when only the name changes", async () => {
  const save = await show({ "/p/crm": 12 });
  expect(pressed()).toHaveLength(1);
  await act(async () => {
    const field = document.querySelector<HTMLInputElement>("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Kasa");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("ctx.editSave");
  expect(save).toHaveBeenCalledWith("Kasa", 12, null);
});

it("picks no color for the person when none is saved", async () => {
  const save = await show({});
  expect(pressed()).toHaveLength(0);
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", null, null);
  await click("ctx.editColor 1");
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", 6, null);
});

it("takes a color of one's own from the field and from the system picker", async () => {
  const save = await show({ "/p/crm": 12 });
  await write(hex(), "12ab34");
  expect(pressed()).toEqual([]);
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", "#12AB34", null);
  await write(document.querySelector<HTMLInputElement>("input[type=color]")!, "#ff8800");
  expect(hex().value).toBe("#FF8800");
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", "#FF8800", null);
  await click("ctx.editColor 1");
  expect(hex().value).toBe("");
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", 6, null);
});

it("does not save something that is no color", async () => {
  await show({});
  await write(hex(), "czerw");
  expect(hex().getAttribute("aria-invalid")).toBe("true");
  expect(saveButton().disabled).toBe(true);
  await write(hex(), "");
  expect(saveButton().disabled).toBe(false);
});

it("opens with the saved color and icon, and goes back to the usual icon", async () => {
  const save = await show({}, { projectColors: { "/p/crm": "#12AB34" }, projectIcons: { "/p/crm": "rocket" } });
  expect(hex().value).toBe("#12AB34");
  expect(pressed("ctx.editIcon")).toEqual(["ctx.icon.rocket"]);
  await click("ctx.icon.truck");
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", "#12AB34", "truck");
  await click("ctx.icon.folder");
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", "#12AB34", null);
});

it("gives up a saved own color when its field is emptied", async () => {
  const save = await show({ "/p/crm": 12 }, { projectColors: { "/p/crm": "#12AB34" } });
  await write(hex(), "");
  expect(document.querySelector<HTMLInputElement>("input[type=color]")!.value).toBe("#3b82f6");
  await click("ctx.editSave");
  expect(save).toHaveBeenLastCalledWith("crm", "", null);
});

it("offers the icon and the own color only for a project", async () => {
  await show({}, {}, { ...target, kind: "session", id: "crm-claude-0" });
  expect(group("ctx.editIcon")).toBeNull();
  expect(hex()).toBeNull();
});
