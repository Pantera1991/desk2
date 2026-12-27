import { useMemo } from "react";
import { screenTranslator } from "@/i18n/platform";
import { usePrefs } from "@/state/prefs";

/** Translator for the Polish literals of the mockup templates and logic. */
export function useTr(): (text: string) => string {
  const { lang } = usePrefs();
  return useMemo(() => screenTranslator(lang), [lang]);
}
