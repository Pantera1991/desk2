import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";
import type { PersistentStatus } from "@desk2/protocol";

let mockPersistent: PersistentStatus = { status: "idle" };

vi.mock("@/state/chats", () => ({
  useChatsCore: () => ({ store: { handleEvent: vi.fn(), send: vi.fn() } }),
  useChatThread: () => ({
    meta: { id: "c1", mirror: false, perm: "ask", cwd: "/tmp/p" },
    chat: { persistent: mockPersistent },
  }),
}));

vi.mock("@/dc/useTr", () => ({ useTr: () => makeTr("pl") }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

import { PersistentBar, VerificationReview } from "./PersistentBar";

test("shows the changed check and its diff before the owner can confirm", () => {
  const html = renderToStaticMarkup(
    <VerificationReview
      review={{ id: "review", diff: "-old check\n+new check", baselineMissing: false }}
      busy={false}
      tr={makeTr("en")}
      onConfirm={() => {}}
      onReject={() => {}}
    />,
  );
  expect(html).toContain("Verified, but the check itself changed.");
  expect(html).toMatch(/<pre[^>]*>-old check\n\+new check<\/pre>.*<button[^>]*>Accept result and finish<\/button>.*<button[^>]*>Reject<\/button>/s);
});

test("keeps confirm and reject actions available when paused after round limit (M-29)", () => {
  mockPersistent = {
    status: "paused",
    objective: "Zrób test",
    round: 3,
    maxRounds: 3,
    elapsedMinutes: 2,
    maxMinutes: 120,
    reason: "round-limit",
    awaitingConfirm: true,
  };
  const html = renderToStaticMarkup(<PersistentBar threadId="c1" />);
  expect(html).toContain("Potwierdź zakończenie");
  expect(html).toContain("Odrzuć");

  mockPersistent = {
    ...mockPersistent,
    verificationReview: { id: "rev-1", diff: "-old\n+new", baselineMissing: false },
  };
  const reviewHtml = renderToStaticMarkup(<PersistentBar threadId="c1" />);
  expect(reviewHtml).toContain("Zaakceptuj wynik i zakończ");
  expect(reviewHtml).toContain("Odrzuć");
});
