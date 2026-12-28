import { useCallback, useMemo } from "react";
import { translate, type MessageKey } from "@/i18n";
import { isPortable, screenTranslator } from "@/i18n/platform";
import { fmtHint, isMac } from "@/lib/platform";
import { usePrefs } from "@/state/prefs";

/** Translator for the Polish literals of the mockup templates and logic. */
export function useTr(): (text: string) => string {
  const { lang } = usePrefs();
  return useMemo(() => screenTranslator(lang), [lang]);
}

/** The same for a screen whose English texts are under its own keys. Outside macOS the words of `platform.ts` go first. */
export function useKeyTr(keys: ReadonlyMap<string, MessageKey>): (text: string) => string {
  const { lang } = usePrefs();
  const shared = useTr();
  return useCallback((text) => {
    const key = lang === "pl" || (!isMac() && isPortable(text)) ? undefined : keys.get(text);
    return key ? fmtHint(translate(lang, key)) : shared(text);
  }, [keys, lang, shared]);
}
