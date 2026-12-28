// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { NewProjectDialog } from "./dialogs";
import skillsTpl from "@/routes/dc/skills.tpl.html?raw";
import accountsTpl from "@/routes/dc/accounts.tpl.html?raw";
import automationsTpl from "@/routes/dc/automations.tpl.html?raw";
import sessionsTpl from "@/routes/dc/sessions.tpl.html?raw";
import filesTpl from "@/routes/dc/files.tpl.html?raw";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

const assertNoAutocorrect = (input: HTMLInputElement, label: string) => {
  expect(input.getAttribute("autocorrect"), `${label}: autocorrect`).toBe("off");
  expect(input.getAttribute("autocapitalize"), `${label}: autocapitalize`).toBe("none");
  expect(input.getAttribute("spellcheck"), `${label}: spellcheck`).toBe("false");
};

describe("M-4: technical inputs disable OS autocorrect and autocapitalize", () => {
  it("disables autocorrect on NewProjectDialog name input", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <NewProjectDialog
            initialName=""
            agents={[]}
            projectsDir="/p"
            onClose={vi.fn()}
            onCreate={vi.fn()}
            onClone={vi.fn()}
            onOpen={vi.fn()}
          />
        </QueryClientProvider>,
      );
    });
    const input = box.querySelector<HTMLInputElement>("input.field")!;
    expect(input).toBeTruthy();
    assertNoAutocorrect(input, "NewProjectDialog name");
  });

  it("renders autocorrect/autocapitalize/spellcheck off through dc/render for MCP command and search fields", async () => {
    await act(async () => {
      root.render(
        <>{renderTemplate(parseTemplate(skillsTpl), {
          showSearch: true,
          adding: true,
          query: "",
          form: { name: "", command: "", agent: "claude" },
          keys: [{ id: "k1", label: "Klucz", name: "", change: vi.fn(), removeLabel: "Usuń", remove: vi.fn() }],
          search: vi.fn(),
          typeName: vi.fn(),
          typeCommand: vi.fn(),
        })}</>,
      );
    });
    const inputs = [...box.querySelectorAll<HTMLInputElement>("input")];
    expect(inputs.length).toBeGreaterThanOrEqual(4);
    for (const input of inputs) {
      assertNoAutocorrect(input, input.placeholder || input.getAttribute("aria-label") || "input");
    }
  });

  it("sets autocorrect=off and autocapitalize=none on technical template inputs", () => {
    for (const [name, tpl] of [
      ["skills.tpl.html", skillsTpl],
      ["accounts.tpl.html", accountsTpl],
      ["automations.tpl.html", automationsTpl],
      ["sessions.tpl.html", sessionsTpl],
      ["files.tpl.html", filesTpl],
    ] as const) {
      expect(tpl, name).toContain('autoCorrect="off"');
      expect(tpl, name).toContain('autoCapitalize="none"');
    }
  });
});
