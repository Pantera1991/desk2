import { useMemo } from "react";
import { diffLineNumbers, highlight, tokenLines } from "./model";

/** Every line carries its number, so that a selection can be sent to an agent (`lib/sendSelection`). */
export function CodePreview({ text, diff = false }: { text: string; diff?: boolean }) {
  const lines = useMemo(() => diff ? [] : tokenLines(highlight(text)), [text, diff]);
  const changed = useMemo(() => diff ? diffLineNumbers(text) : [], [text, diff]);
  return <pre className="fp-code" tabIndex={0}><code>{diff
    ? changed.map((line, i) => <span className={line.sign === "+" ? "fp-add" : line.sign === "-" ? "fp-del" : ""} key={i}
      {...(line.inHunk && { "data-sel-line": line.n ?? "", "data-sel-sign": "" })}>{line.text}{"\n"}</span>)
    : lines.map((line, i) => <span data-sel-line={i + 1} key={i}>
      {line.map((token, j) => <span className={"fp-token-" + token.kind} key={j}>{token.text}</span>)}{i < lines.length - 1 && "\n"}</span>)}</code></pre>;
}
