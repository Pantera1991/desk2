import { expect, it } from "vitest";
import { mirrorReady, mirrorStep } from "./mirrorOrder";

it("closes a chat only after it has opened, also when the opening failed, and opens it again after that", async () => {
  const log: string[] = [];
  let opened = (_: Error) => {};
  const open = mirrorStep("a", () => new Promise((_, no) => { opened = no; }));
  const close = mirrorStep("a", async () => void log.push("close"));
  const again = mirrorStep("a", async () => void log.push("open"));
  const sent = mirrorReady("a").then(() => log.push("send"));
  await mirrorStep("b", async () => void log.push("other chat"));
  expect(log).toEqual(["other chat"]);
  opened(new Error("no tmux"));
  await expect(open).rejects.toThrow("no tmux");
  await Promise.all([close, again, sent]);
  expect(log).toEqual(["other chat", "close", "open", "send"]);
});
