import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { api } from "@/lib/api";
import { Remarks } from "@/lib/remarks";
import { useChatsCore } from "./chats";

const RemarksContext = createContext<Remarks | null>(null);

/** App-wide: the conversation goes on, and its remarks come, also after the person has left the chat. */
export function RemarksProvider({ children }: { children: ReactNode }) {
  const { store, queue } = useChatsCore();
  const remarks = useMemo(() => new Remarks(api, store, queue), [store, queue]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void api.onRemarksChanged((chat) => void remarks.refresh(chat)).then((fn) => (dead ? fn() : (off = fn)));
    return () => {
      dead = true;
      off?.();
    };
  }, [remarks]);
  return <RemarksContext.Provider value={remarks}>{children}</RemarksContext.Provider>;
}

export const useOptionalRemarks = () => useContext(RemarksContext);
