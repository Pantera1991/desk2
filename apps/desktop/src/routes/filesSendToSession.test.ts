import { describe, expect, it } from "vitest";
import filesSource from "./files.tsx?raw";

describe("L-11: FilesView Send to session pastes without Enter", () => {
  it("uses pasteIntoSession instead of typeIntoSession so the mention waits in the prompt", () => {
    expect(filesSource).toContain("api.pasteIntoSession(");
    expect(filesSource).not.toContain("api.typeIntoSession(");
  });
});
