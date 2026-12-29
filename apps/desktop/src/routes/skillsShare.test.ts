import { expect, it } from "vitest";
import type { SharedLink, SharedOverview } from "@/lib/skillsShareApi";
import { choices, gets } from "./skillsShare";

const link = (id: string, more: Partial<SharedLink>): SharedLink =>
  ({ id, name: id, kind: "claude", project: null, program: false, place: id, key: false, claude: true, on: [], conflicts: [], cannot: [], onlyClaude: false, ...more });
const all: SharedOverview = {
  agents: ["codex", "agy"], missing: [], skills: [], damaged: [], connectors: [], plugins: [], canUndo: false, keep: true, waiting: [],
  links: [link("crm", { key: true, on: ["codex"], conflicts: [{ agent: "codex", theirs: "old", key: false }] }), link("docs", {}), link("mine", { onlyClaude: true })],
};
const picks = { agents: ["codex", "agy"], skipped: [], keys: false, replace: [] as string[] };

it("a connection with a key goes out only with the consent, and theirs gives way only when the person chose so", () => {
  expect(choices(all, picks)).toEqual([{ id: "docs", place: "docs", key: false, replace: [] }]);
  expect(choices(all, { ...picks, keys: true })[0]).toEqual({ id: "crm", place: "crm", key: true, replace: [] });
  expect(gets(all, { ...picks, keys: true }, "codex").links).toBe(1);
  // A choice for an agent that is not ticked says nothing.
  const chosen = { ...picks, keys: true, replace: ["crm|codex"] };
  expect(choices(all, chosen)[0].replace).toEqual(["codex"]);
  expect(choices(all, { ...chosen, agents: ["agy"] })[0].replace).toEqual([]);
});
