import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { translate } from "@/i18n";
import { VoiceEnginePanel } from "./VoiceEnginePanel";

vi.mock("@/lib/api", () => ({ api: {}, isTauriRuntime: () => true }));
vi.mock("@/state/prefs", () => ({
  usePrefs: () => ({ lang: "pl" }),
  useT: () => (key: Parameters<typeof translate>[1]) => translate("pl", key),
}));

describe("visible TTS engine", () => {
  it("shows the real fallback reason and fix action", () => {
    const html = renderToStaticMarkup(<VoiceEnginePanel status={{ engine: "system", reason: "helper_missing" }} refresh={async () => {}} />);
    expect(html).toContain("Głos systemowy (zapasowy)");
    expect(html).toContain("brakuje pomocnika");
    expect(html).toContain("Sprawdź ponownie");
  });
  it("labels the model license and size before offering a ZONOS3-Mini download", () => {
    const html = renderToStaticMarkup(<VoiceEnginePanel status={{ engine: "system", reason: "weights_missing", zonos3: true }} refresh={async () => {}} />);
    expect(html).toContain("Apache-2.0");
    expect(html).toContain("1,1 GB");
    expect(html).toContain("Pobierz głos ZONOS3-Mini");
  });
  it("does not offer a fake fix while a ready local engine is selected", () => {
    const html = renderToStaticMarkup(<VoiceEnginePanel status={{ engine: "zonos3", reason: null, voice: "piotr" }} refresh={async () => {}} />);
    expect(html).toContain("ZONOS3-Mini · Piotr");
    expect(html).not.toContain("<button");
  });
});
