import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE } from "@/lib/nav";
import type { OptionTab } from "@/lib/optionTabs";
import { IconArrow, IconSliders } from "./icons";

/**
 * The button of a screen's own view: always in its top right corner, with the same picture and a name that says what it
 * changes („Widok makiet”). The last row leads to the full Ustawienia. In a small window it says only „Widok”.
 * Sesje and Rozmowy have the same one in their templates.
 */
export function ViewMenu({ label, link, tab, className, children }: { label: string; link: string; tab?: OptionTab; className?: string; children: (close: () => void) => ReactNode }) {
  const tr = useTr();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node | null)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(false);
      root.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div className={className} style={{ position: "relative", flex: "none" }} ref={root}>
      <button type="button" className="btn-quiet view-btn" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>
        <IconSliders width={14} height={14} />
        <span className="view-word">{label}</span>
        <span className="view-short">{tr("Widok")}</span>
      </button>
      {open && (
        <div className="menu view-menu" role="menu" aria-label={label}>
          {children(close)}
          <div className="sep" />
          <button type="button" role="menuitem" className="to-settings" onClick={() => { close(); void navigate({ to: SCREEN_ROUTE.opcje, ...(tab && { search: { tab } as never }) }); }}>
            <IconSliders />
            {link}
            <IconArrow />
          </button>
        </div>
      )}
    </div>
  );
}
