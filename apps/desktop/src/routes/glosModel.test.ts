import { describe, expect, it } from "vitest";
import type { VoiceModelStatus } from "@desk2/protocol";
import {
  buildPipeline,
  filterGesturesByGroup,
  formatModelSize,
  GESTURES,
  GROUPS,
  localSttStatusLine,
  matchVoiceReaction,
  normalizeSpeechLanguage,
  skeleton,
  speechModelRows,
  SPEECH,
  MODELS,
  voiceCommands,
} from "./glosModel";

describe("glosModel", () => {
  it("offers the approved local STT and TTS models including TinyASR PL, TinyASR EN, ZONOS3-Mini and Piper PL", () => {
    expect(SPEECH.map((model) => model.id)).toEqual(["tinyasr", "tinyasr-en", "zonos3", "piper-pl", "reverb"]);
    expect(JSON.stringify({ MODELS, pipeline: buildPipeline(0) })).not.toMatch(/MLX|Whisper|Parakeet/);
  });
  it("contains only the five recognized gestures", () => {
    expect(GROUPS).toContain("Kawa i blokada");
    expect(GESTURES.map((g) => g.id)).toEqual(["C1", "C5", "F1", "F2", "F3"]);
    const groupF = filterGesturesByGroup(5);
    expect(groupF.map((g) => g.id)).toEqual(["F1", "F2", "F3"]);
    expect(groupF.map((g) => g.name)).toEqual(["Kawa", "Blokada", "Odblokowanie twarzą"]);
  });

  it("includes wake, coffee, lock and unlock refusal in voice commands", () => {
    const cmds = voiceCommands("atlas");
    const labels = cmds.map((c) => c[0]);
    expect(labels).toContain("atlas");
    expect(labels).toContain("hej atlas");
    expect(labels).toContain("kawa");
    expect(labels).toContain("zablokuj");
    expect(labels).toContain("odblokuj");
    expect(labels).toContain("atlas, …");
    expect(matchVoiceReaction("odblokuj", "desk")).toContain("nie odblokuję");
    expect(matchVoiceReaction("kawa", "desk")).toContain("kawę");
  });

  it("builds a 21-point hand skeleton SVG path", () => {
    const sk = skeleton("cup", "translate(14 0)");
    expect(sk.dots).toHaveLength(21);
    expect(sk.bones.startsWith("M")).toBe(true);
    expect(sk.transform).toBe("translate(14 0)");
  });

  it("computes total pipeline latency for each model option", () => {
    expect(buildPipeline(0).latency).toBe(360);
    expect(buildPipeline(1).latency).toBe(960);
    expect(buildPipeline(2).latency).toBe(410);
  });

  it("defaults the live conversation engine to Auto and lists Local, OpenAI, Gemini and Claude", async () => {
    const { ENGINE_CHOICES, DEFAULT_ENGINE_CHOICE, SPEECH } = await import("./glosModel");
    expect(DEFAULT_ENGINE_CHOICE).toBe("auto");
    expect(ENGINE_CHOICES.map((e) => e.id)).toEqual(["auto", "local", "openai", "gemini", "claude"]);
    expect(SPEECH.map((s) => s.id)).toEqual(["tinyasr", "tinyasr-en", "zonos3", "piper-pl", "reverb"]);
  });

  it("maps VoiceModelStatus into speech model rows and formats sizes", () => {
    expect(formatModelSize(740 * 1024 * 1024)).toBe("740 MB");
    expect(formatModelSize(Math.round(2.4 * 1024 * 1024 * 1024))).toBe("2,4 GB");
    const status: VoiceModelStatus = {
      activeSttId: "tinyasr",
      activeTtsId: "piper-pl",
      running: false,
      stt: { configured: "tinyasr", active: "tinyasr", helperAvailable: true, disabled: false, failures: 0, reason: null },
      legacyModelsBytes: 0,
      models: [
        { id: "tinyasr", name: "TinyASR Polski (pl/cs/sk)", kind: "rozpoznawanie mowy · PL/CS/SK · GPL-3.0", sizeBytes: 34 * 1024 * 1024, recommended: true, state: "ready", progress: 100, error: null },
        { id: "tinyasr-en", name: "TinyASR English (en/es/it/pt)", kind: "rozpoznawanie mowy · EN/ES/IT/PT · GPL-3.0", sizeBytes: 34 * 1024 * 1024, recommended: false, state: "missing", progress: 0, error: null },
        { id: "piper-pl", name: "Piper PL (Gosia)", kind: "głos agentów · MIT", sizeBytes: 64 * 1024 * 1024, recommended: true, state: "ready", progress: 100, error: null },
        { id: "reverb", name: "Reverb-TTS", kind: "głos agentów", sizeBytes: 1_001_636_896, recommended: false, state: "downloading", progress: 42, error: null },
      ],
    };
    const rows = speechModelRows(status);
    expect(rows.map((r) => r.id)).toEqual(["tinyasr", "tinyasr-en", "zonos3", "piper-pl", "reverb"]);
    expect(rows.find((r) => r.id === "tinyasr")).toMatchObject({ done: true, busy: false, idle: false, rec: true, pct: "100%" });
    expect(rows.find((r) => r.id === "tinyasr-en")).toMatchObject({ done: false, busy: false, idle: true, unavailable: false, rec: false, pct: "0%" });
    expect(rows.find((r) => r.id === "piper-pl")).toMatchObject({ done: true, busy: false, idle: false, pct: "100%" });
    expect(rows.find((r) => r.id === "reverb")).toMatchObject({ done: false, busy: true, idle: false, unavailable: false, pct: "42%" });

    const withoutHelper = speechModelRows({
      ...status,
      stt: { configured: "tinyasr", active: null, helperAvailable: false, disabled: false, failures: 0, reason: "helper_missing" },
    });
    expect(withoutHelper.find((r) => r.id === "tinyasr")).toMatchObject({ unavailable: true, idle: false });
    expect(withoutHelper.find((r) => r.id === "tinyasr-en")).toMatchObject({ unavailable: true, idle: false });
    expect(
      localSttStatusLine(
        { ...status, stt: { configured: "tinyasr", language: "pl", active: null, helperAvailable: true, disabled: false, failures: 0, reason: "offline" } },
        (t) => t,
      ),
    ).toContain("Brak internetu");
    expect(normalizeSpeechLanguage(undefined)).toBe("pl");
    expect(normalizeSpeechLanguage("")).toBe("pl");
    expect(normalizeSpeechLanguage("pl")).toBe("pl");
    expect(normalizeSpeechLanguage("de")).toBe("pl");
    expect(normalizeSpeechLanguage("en")).toBe("en");
    expect(normalizeSpeechLanguage("EN")).toBe("en");
    expect(
      localSttStatusLine(
        {
          ...status,
          activeSttId: null,
          stt: { configured: "tinyasr", language: "en", active: null, helperAvailable: true, disabled: false, failures: 0, reason: "downloading" },
          models: status.models.map((m) => (m.id === "tinyasr-en" ? { ...m, state: "downloading", progress: 63 } : m)),
        },
        (t) => t,
      ),
    ).toContain("63%");
    expect(
      localSttStatusLine(
        { ...status, activeSttId: null, stt: { configured: "tinyasr", language: "en", active: null, helperAvailable: true, disabled: false, failures: 0, reason: "model_missing" } },
        (t) => t,
      ),
    ).toContain("TinyASR English");

    const linuxRows = speechModelRows({
      ...status,
      tts: { engine: "system", reason: "unsupported_platform" },
      models: status.models.map((m) => (m.id === "reverb" ? { ...m, recommended: true, state: "missing", progress: 0 } : m)),
    });
    expect(linuxRows.find((r) => r.id === "reverb")).toMatchObject({ rec: false, idle: false, unavailable: true });
    // Piper downloaded meanwhile speaks, and has no reason of its own (L-12).
    const withPiper = speechModelRows({ ...status, tts: { engine: "piper-pl", reason: null, reverb: false }, models: status.models.map((m) => (m.id === "reverb" ? { ...m, state: "missing", progress: 0 } : m)) });
    expect(withPiper.find((r) => r.id === "reverb")).toMatchObject({ rec: false, idle: false, unavailable: true });
  });

  it("excludes demo names from voice reactions", () => {
    const reactions = [
      ...voiceCommands("desk").map((c) => c[1]),
      matchVoiceReaction("Claude, sprawdź testy", "desk"),
      matchVoiceReaction("desk, podsumuj", "desk"),
      matchVoiceReaction("nieznana fraza xyz", "desk"),
    ];
    for (const r of reactions) {
      expect(r).not.toContain("acme-crm");
      expect(r).not.toContain("do Ani");
    }
  });
});
