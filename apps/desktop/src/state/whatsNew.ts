import { useEffect } from "react";
import { isBrowserPreview } from "@/lib/runtime";
import { shownVersion, unseenVersions } from "@/lib/whatsNew";
import { useDesk } from "./deskContext";

/** How many described versions wait to be read, for the quiet dot in the rail. On a fresh install nothing is new. */
export function useUnreadVersions(firstRun: boolean): number {
  const { layout, version, updateLayout } = useDesk();
  const lastSeen = layout?.lastSeenVersion ?? "";
  const fresh = Boolean(firstRun && layout && version && !lastSeen);
  useEffect(() => {
    // A failed write costs only a dot after the next start.
    if (fresh) void updateLayout({ lastSeenVersion: version }).catch(() => {});
  }, [fresh, updateLayout, version]);
  return layout && version && !firstRun ? unseenVersions(shownVersion(version, isBrowserPreview()), lastSeen).length : 0;
}
