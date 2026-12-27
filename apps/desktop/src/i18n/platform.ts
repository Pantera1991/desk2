import { fmtHint, isMac } from "@/lib/platform";
import { translate, type Lang, type MessageKey } from "./index";
import { makeTr } from "./tpl";

// Only whole UI literals. Never rewrite a host name, path or interpolated text.
const portable = new Map<string, MessageKey>([
  ["Ten Mac", "platform.computer"],
  ["Zwykły Mac", "platform.normal"],
  ["Mac", "platform.device"],
  ["Na tym Macu", "platform.onDevice"],
  ["Finder", "platform.folder"],
  ["Pokaż w Finderze", "platform.reveal"],
  ["Otwórz w Finderze", "platform.open"],
  ["Pokazuję w Finderze · {path}", "platform.showing"],
  ["Nie udało się otworzyć Findera: {e}", "platform.folderError"],
  ["Dyktuj w dowolnej aplikacji na Macu (Slack, Chrome, Mail, VS Code, Terminal, Desk) — wpisuje prosto w kursor.", "platform.dictate"],
  ["Offline na tym Macu · zero chmury", "platform.offline"],
  ["Wbudowana przeglądarka Desk to silnik Safari, który nie ma rozszerzeń Chrome. Ten profil otwiera się w {browser}: z Twoim kontem Google, rozszerzeniami i MCP dla agentów.", "platform.browser"],
  ["Pracuje w chmurze, nie na tym Macu", "platform.cloud"],
  ["Własny tunel cloudflared skonfigurowany na tym Macu.", "platform.tunnel"],
  ["Telefon i Mac milczą.", "platform.silentBoth"],
  ["Mac milczy.", "platform.silent"],
  ["Telefon i Mac milczą do rana. Wyjątki są na dole.", "platform.untilMorningBoth"],
  ["Mac milczy do rana. Wyjątki są na dole.", "platform.untilMorning"],
  ["Telefon i Mac odezwą się tylko wtedy, gdy stanie cała praca albo Mac będzie zaraz zasypiał.", "platform.alertBoth"],
  ["Mac odezwie się tylko wtedy, gdy stanie cała praca albo będzie zaraz zasypiał.", "platform.alert"],
  ["Mac nie zaśnie, dopóki trwa praca.", "platform.awake"],
  ["Mac nie zaśnie, dopóki trwa praca i klapa jest otwarta.", "platform.awakeLid"],
  ["Mac może zasnąć, bo nikt nie pracuje.", "platform.sleep"],
  ["Mac działa na baterii: {n}%", "platform.battery"],
  ["Podłącz zasilanie. Przy 15% Mac zaśnie, a praca stanie.", "platform.plugIn"],
  ["Teraz zamknięcie klapy usypia Maca.", "platform.lid"],
  ["Mac działa na baterii. Przy 20% telefon się odezwie.", "platform.batteryPhone"],
  ["Mac działa na baterii. Przy 20% się odezwie.", "platform.batteryAlone"],
  ["Desk odezwał się o {time}: kończyła się bateria i Mac miał zaraz zasnąć.", "platform.lowBattery"],
]);

export function screenTranslator(lang: Lang, mac = isMac()) {
  const tr = makeTr(lang);
  if (mac) return tr;
  return (literal: string) => {
    const key = portable.get(literal);
    return key ? translate(lang, key) : fmtHint(tr(literal), false);
  };
}
