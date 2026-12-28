import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { VoiceModelInfo } from "@desk2/protocol";
import { translate } from "@/i18n";
import { markReverbMigrationNoticeSeen } from "@/lib/voiceDefaults";
import { ReverbDownloadPanel } from "./ReverbDownloadPanel";
import { ReverbNonCommercialBanner } from "./ReverbNonCommercialBanner";

vi.mock("@/lib/api", () => ({ api: { voiceModelDownload: vi.fn(), openExternal: vi.fn() }, isTauriRuntime: () => true }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: "pl" }), useT: () => (key: Parameters<typeof translate>[1]) => translate("pl", key) }));

const model: VoiceModelInfo = { id: "reverb", name: "Reverb-TTS", kind: "głos", sizeBytes: 1001636896, recommended: false, state: "missing", progress: 0, error: null };

describe("shared voice screen / Reverb non-commercial disclosure", () => {
  beforeEach(() => localStorage.clear());

  it("shows plain non-commercial badge, sentence, and license link before the download click", () => {
    const html = renderToStaticMarkup(<ReverbDownloadPanel initial={model} />);
    expect(html).toContain("Tylko do użytku niekomercyjnego");
    expect(html).toContain("Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.");
    expect(html).toContain("https://creativecommons.org/licenses/by-nc/4.0/");
    expect(html).toContain("CC BY-NC 4.0");
    expect(html).toContain("dekoder");
    expect(html).toContain("Pobierz pełny model Reverb");
    expect(html.indexOf("Tylko do użytku niekomercyjnego")).toBeLessThan(html.indexOf("<button"));
  });

  it("shows download progress and pause, or resume after interruption", () => {
    const progress = renderToStaticMarkup(<ReverbDownloadPanel initial={{ ...model, state: "downloading", progress: 42 }} />);
    expect(progress).toContain('value="42"');
    expect(progress).toContain("Wstrzymaj pobieranie");
    const paused = renderToStaticMarkup(<ReverbDownloadPanel initial={{ ...model, progress: 42 }} />);
    expect(paused).toContain("Wznów pobieranie");
  });

  it("keeps the non-commercial notice visible even when Reverb is already downloaded", () => {
    const html = renderToStaticMarkup(<ReverbDownloadPanel initial={{ ...model, state: "ready", progress: 100 }} />);
    expect(html).toContain("Gotowy");
    expect(html).toContain("Tylko do użytku niekomercyjnego");
    expect(html).toContain("Do pracy wybierz ZONOS3-Mini.");
    expect(html).toContain("https://creativecommons.org/licenses/by-nc/4.0/");
    expect(html).not.toContain("<button");
  });

  it("shows the one-time migration banner once for existing Reverb users with switch button", () => {
    const shown = renderToStaticMarkup(
      <ReverbNonCommercialBanner ttsMode="reverb" activeEngine="reverb" onSwitchToZonos3={() => {}} />,
    );
    expect(shown).toContain("Tylko do użytku niekomercyjnego");
    expect(shown).toContain("Przełącz na ZONOS3-Mini");
    expect(shown).toContain("Zostaw Reverb (prywatnie)");
    expect(shown).toContain("https://creativecommons.org/licenses/by-nc/4.0/");

    markReverbMigrationNoticeSeen();
    const afterSeen = renderToStaticMarkup(
      <ReverbNonCommercialBanner ttsMode="reverb" activeEngine="reverb" onSwitchToZonos3={() => {}} />,
    );
    expect(afterSeen).toBe("");
  });
});
