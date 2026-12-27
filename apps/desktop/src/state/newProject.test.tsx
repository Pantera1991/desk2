// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useNewProject } from "./newProject";

it("does not open a new project with the name typed in ⌘P for an earlier one", () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  let now!: ReturnType<typeof useNewProject>;
  const Probe = () => { now = useNewProject(); return null; };
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  act(() => { now.setNewProjectName("sklep"); now.setNewProjectOpen(true); });
  expect([now.newProjectOpen, now.newProjectName]).toEqual([true, "sklep"]);
  act(() => now.setNewProjectOpen(false));
  act(() => now.setNewProjectOpen(true));
  expect([now.newProjectOpen, now.newProjectName]).toEqual([true, ""]);
  act(() => root.unmount());
});
