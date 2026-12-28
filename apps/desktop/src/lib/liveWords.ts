// What a sentence said while Desk works is for, told without a model. Pure rules, no DOM, no Tauri.
import { plain } from "./spokenAnswer";

/**
 * "stop": end the task now. "wait": pause it. "resume": go on after a pause. "fix": it changes the task that runs
 * ("nie, w Brave", "ten drugi"). "new": a task of its own, done after the one that runs.
 */
export type SpokenKind = "stop" | "wait" | "resume" | "fix" | "new";

const words = (text: string) => new Set(text.split("|"));
/** Whole sentences, after a call such as "Desk" or "halo". */
const STOP = words("stop|stój|przestań|przerwij|zatrzymaj|zatrzymaj się|anuluj|koniec|dość|nie rób tego|stop stop|cancel");
const WAIT = words("czekaj|zaczekaj|poczekaj|chwila|chwileczkę|moment|wstrzymaj|pauza|wait");
const RESUME = words("dalej|kontynuuj|wznów|rób dalej|działaj dalej|jedź dalej|możesz dalej|go on|continue");
const CALL = /^(?:desk|halo|hej|ej|okej desk|ok desk)\s+/u;
const PLEASE = /\s+(?:proszę|teraz|już)$/u;
/** The first word of a sentence that changes what is being done rather than giving something new. */
const FIX_START = words(
  "nie|ten|ta|to|te|tamten|tamta|tamto|tego|tej|tym|drugi|druga|drugie|pierwszy|pierwsza|pierwsze|trzeci|trzecia|" +
  "ostatni|ostatnia|ostatnie|w|we|na|do|jednak|raczej|zamiast|chodzi|chodziło|miałem|miałam|lepiej|inny|inna|inne|" +
  "poprawka|sorry|przepraszam|wyżej|niżej|obok|tylko|bez",
);

export function spokenKind(text: string): SpokenKind {
  const said = plain(text).replace(CALL, "").replace(PLEASE, "");
  if (STOP.has(said)) return "stop";
  if (WAIT.has(said)) return "wait";
  if (RESUME.has(said)) return "resume";
  return FIX_START.has(said.split(" ")[0] ?? "") ? "fix" : "new";
}
