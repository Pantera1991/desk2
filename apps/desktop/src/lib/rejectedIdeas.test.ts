// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  addRejectedIdea,
  clearRejectedIdeasCache,
  formatRejectedPrompt,
  getRejectedIdeas,
  parseExplicitRejection,
  removeRejectedIdea,
} from "./rejectedIdeas";

describe("rejectedIdeas", () => {
  beforeEach(() => {
    localStorage.clear();
    clearRejectedIdeasCache();
  });

  it("records, deduplicates, formats, and deletes rejected mockup and task ideas", () => {
    const m = addRejectedIdea("/p/shop", "mockup", "Ekran główny", "Bez karuzeli na górze", "c1");
    expect(m).not.toBeNull();
    // Duplicate ignored
    expect(addRejectedIdea("/p/shop", "mockup", "Ekran główny", "bez karuzeli na górze", "c1")).toBeNull();
    const t = addRejectedIdea("/p/shop", "task", "Bash", "Nie uruchamiaj migracji", "c1");
    expect(t).not.toBeNull();

    const list = getRejectedIdeas("/p/shop", "c1");
    expect(list).toHaveLength(2);

    const formatted = formatRejectedPrompt("/p/shop", "c1");
    expect(formatted?.text).toContain("[Odrzucone pomysły");
    expect(formatted?.text).toContain("[Makieta: Ekran główny] Bez karuzeli na górze");
    expect(formatted?.text).toContain("[Zadanie: Bash] Nie uruchamiaj migracji");

    removeRejectedIdea(t!.id);
    const after = getRejectedIdeas("/p/shop", "c1");
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(m!.id);
    expect(formatRejectedPrompt("/p/shop", "c1")?.text).not.toContain("migracji");
  });

  it("parses explicit owner rejection lines", () => {
    expect(parseExplicitRejection("odrzuć: nie dodawaj zakładek")).toBe("nie dodawaj zakładek");
    expect(parseExplicitRejection("nie chcę: ciemnych ramek wokół kart")).toBe("ciemnych ramek wokół kart");
    expect(parseExplicitRejection("reject: skip automatic rebase")).toBe("skip automatic rebase");
    expect(parseExplicitRejection("zwykła wiadomość o czymś innym")).toBeNull();
  });
});
