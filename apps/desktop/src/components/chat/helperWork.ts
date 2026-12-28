import { subagentCards, type Block, type SubagentBlock, type Turn } from "@/lib/chatModel";

function blockOf(blocks: Block[], id: string): SubagentBlock | undefined {
  for (const b of blocks) {
    if (b.kind !== "subagent") continue;
    const hit = b.id === id ? b : blockOf(b.children, id);
    if (hit) return hit;
  }
}

/** The work of one agent inside a chat, in the newest answer that has it. */
export function helperWork(turns: readonly Turn[], id: string) {
  for (const turn of turns.toReversed()) {
    const block = turn.role === "agent" ? blockOf(turn.blocks, id) : undefined;
    if (block && turn.role === "agent") return { turnId: turn.id, block, card: subagentCards(turn.blocks).find((c) => c.id === id)! };
  }
  return null;
}
