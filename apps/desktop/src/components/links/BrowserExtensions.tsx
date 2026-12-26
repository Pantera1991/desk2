import { useEffect, useId, useRef, useState } from "react";
import { AppWindow, Eye, ExternalLink, FolderOpen, Loader2, Puzzle, Server, Shield, SlidersHorizontal } from "lucide-react";
import {
  askFor, browserExtensions as extensions, useBrowserExtensions, useFreshExtensions, type AddedExtension, type FoundExtension,
} from "@/lib/browserExtensions";
import { canLogin, startLogin, useBrowserLogin } from "@/lib/browserLogin";
import type { NativeTab } from "@/lib/nativeBrowser";
import type { MessageKey } from "@/i18n";
import { useT } from "@/state/prefs";
import "./links.css";

function Icon({ of, small }: { of: { icon: string | null; passwords?: boolean }; small?: boolean }) {
  const size = small ? 12 : 17;
  return (
    <span className="extension-icon" data-small={small || undefined} aria-hidden="true">
      {of.icon ? <img src={of.icon} alt="" /> : of.passwords ? <Shield size={size} /> : <Puzzle size={size} />}
    </span>
  );
}

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button type="button" className="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />;
}

/** On the bar: the icons of the extensions, then the button that opens their list in place of the page. */
export function ExtensionButtons({ tab, open, onToggle, className }: { tab: NativeTab | null; open: boolean; onToggle: () => void; className: string }) {
  const t = useT();
  const { data } = useBrowserExtensions();
  if (!data?.available) return null;
  return (
    <>
      {data.added.filter((e) => e.enabled && e.pinned && !e.error).map((e) => {
        const away = !!tab && !tab.extended;
        const label = away ? `${e.name}. ${t("link.extAway")}` : e.name;
        return (
          <button key={e.id} type="button" className={`${className} extension-button`} data-away={away || undefined} title={label} aria-label={label} aria-haspopup="dialog"
            onClick={(event) => extensions.popup(e.id, event.currentTarget)}><Icon of={e} small /></button>
        );
      })}
      <button type="button" className={`${className} extension-button`} title={t("link.ext")} aria-label={t("link.ext")} aria-expanded={open} onClick={onToggle}><Puzzle size={15} /></button>
    </>
  );
}

/** The strip above a page while an extension waits for a yes or a no. */
export function ExtensionAskBar({ tab }: { tab: NativeTab | null }) {
  const t = useT();
  const { data, busy } = useBrowserExtensions();
  const ask = askFor(data?.asks ?? [], tab?.url);
  if (!ask) return null;
  const more = ask.permissions.map((p) => t(CAN[p] ?? "link.extCanOther", { name: p })).join(", ");
  return (
    <div className="login-bar" role="status">
      <Puzzle size={14} />
      <span>{ask.site ? t("link.extAskSite", { name: ask.name, site: ask.site }) : t("link.extAskMore", { name: ask.name, more })}</span>
      <button type="button" className="extension-quiet" disabled={!!busy} onClick={() => void extensions.answer(ask, false)}>{t("link.extNo")}</button>
      <button type="button" className="btn-primary btn-sm" disabled={!!busy} onClick={() => void extensions.answer(ask, true)}>{t("link.extYes")}</button>
    </div>
  );
}

/** What a permission lets an extension do. The ones that show nothing to it and change nothing are not named. */
const CAN: Record<string, MessageKey> = {
  bookmarks: "link.extCanBookmarks",
  clipboardRead: "link.extCanClipboardRead",
  clipboardWrite: "link.extCanClipboardWrite",
  cookies: "link.extCanCookies",
  downloads: "link.extCanDownloads",
  history: "link.extCanHistory",
  notifications: "link.extCanNotifications",
  webNavigation: "link.extCanNavigation",
  webRequest: "link.extCanRequests",
};
const QUIET = new Set(["activeTab", "alarms", "contextMenus", "menus", "idle", "offscreen", "scripting", "sidePanel", "storage", "tabs", "unlimitedStorage", "nativeMessaging", "webRequestBlocking", "webRequestAuthProvider"]);

/** Asks before anything is added. */
function Consent({ of, onDone }: { of: FoundExtension; onDone: () => void }) {
  const t = useT();
  const { busy, error } = useBrowserExtensions();
  const [everywhere, setEverywhere] = useState(true);
  const group = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const pages = of.sites === null || of.sites.length > 0;
  const others = [...new Set(of.permissions.filter((p) => !QUIET.has(p)).map((p) => t(CAN[p] ?? "link.extCanOther", { name: p })))];
  const choice = (value: boolean, name: MessageKey, hint?: MessageKey) => (
    <label className="extension-choice">
      <input type="radio" name={group} checked={everywhere === value} onChange={() => setEverywhere(value)} />
      <span><b>{t(name)}</b>{hint && <small>{t(hint)}</small>}</span>
    </label>
  );
  return (
    <section className="profile-card" aria-label={t("link.extAddTitle", { name: of.name })}>
      <div className="extension-who">
        <Icon of={of} />
        <div className="profile-head">
          <h3 ref={title} tabIndex={-1}>{t("link.extAddTitle", { name: of.name })}</h3>
          <p>{of.signed ? <>{of.maker} · <span className="extension-ok">{t("link.extSigned")}</span></> : <span className="extension-warn">{t("link.extUnsigned")}</span>}</p>
        </div>
      </div>
      <h4 className="extension-part">{t("link.extCan")}</h4>
      <ul className="extension-can">
        {pages && <li><Eye size={15} /><div><b>{t("link.extCanPages")}</b>
          <small>{t(of.passwords ? "link.extCanPagesPasswords" : "link.extCanPagesHint")}{of.sites && ` ${t("link.extCanSites", { sites: of.sites.join(", ") })}`}</small></div></li>}
        {of.permissions.includes("tabs") && <li><AppWindow size={15} /><div><b>{t("link.extCanTabs")}</b><small>{t("link.extCanTabsHint")}</small></div></li>}
        {of.permissions.some((p) => p === "storage" || p === "unlimitedStorage") && <li><Server size={15} /><div><b>{t("link.extCanStore")}</b><small>{t("link.extCanStoreHint")}</small></div></li>}
        {others.length > 0 && <li><SlidersHorizontal size={15} /><div><b>{t("link.extCanMore")}</b><small>{others.join(", ")}</small></div></li>}
      </ul>
      {pages && (
        <fieldset className="extension-where">
          <legend className="extension-part">{t("link.extWhere")}</legend>
          {choice(true, of.sites ? "link.extTheirSites" : "link.extEverywhere", of.passwords ? "link.extEverywhereHint" : undefined)}
          {choice(false, "link.extAsk", "link.extAskHint")}
        </fieldset>
      )}
      {error && <p className="profile-note" role="alert">{error}</p>}
      <div className="extension-end">
        <button type="button" className="extension-quiet" disabled={!!busy} onClick={onDone}>{t("link.extCancel")}</button>
        <button type="button" className="profile-use" disabled={!!busy} onClick={() => void extensions.add(of.path, everywhere).then((done) => done && onDone())}>
          {busy === of.path ? <Loader2 size={14} className="session-browser-spin" /> : t("link.extAdd")}</button>
      </div>
    </section>
  );
}

function Row({ of }: { of: AddedExtension }) {
  const t = useT();
  const { busy } = useBrowserExtensions();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const more = useId();
  const says = of.error ? t("link.extError", { e: of.error }) : t(!of.enabled ? "link.extOff" : of.everywhere ? "link.extOnAll" : "link.extOnAsk");
  return (
    <div className="extension-row" data-open={open || undefined}>
      <button type="button" className="extension-name" aria-expanded={open} aria-controls={more} onClick={() => { setOpen(!open); setLeaving(false); }}>
        <Icon of={of} />
        <span><strong>{of.name}</strong><small data-bad={!!of.error || undefined}>{says}</small></span>
      </button>
      {of.error ? <button type="button" className="extension-quiet" aria-label={`${t("link.retry")}: ${of.name}`} disabled={!!busy} onClick={() => void extensions.retry(of.id)}>
          {busy === of.id ? <Loader2 size={14} className="session-browser-spin" /> : t("link.retry")}</button>
        : <Switch on={of.enabled} label={of.name} disabled={!!busy} onChange={(enabled) => void extensions.set(of.id, { enabled })} />}
      {open && (
        <div className="extension-more" id={more}>
          <div><span>{t("link.extPin")}</span><Switch on={of.pinned} label={`${t("link.extPin")}: ${of.name}`} disabled={!!busy} onChange={(pinned) => void extensions.set(of.id, { pinned })} /></div>
          <div>
            <span>{t("link.extAgents")}<small>{t("link.extAgentsHint")}</small>
              {of.heldBy.length > 0 && <small className="extension-warn">{t("link.extAgentsHeld", { names: of.heldBy.join(", ") })}</small>}</span>
            <Switch on={of.agentPages} label={`${t("link.extAgents")}: ${of.name}`} disabled={!!busy} onChange={(agentPages) => void extensions.set(of.id, { agentPages })} />
          </div>
          <hr />
          {leaving ? (
            <>
              <p><b>{t("link.extRemoveTitle", { name: of.name })}</b><small>{t(of.passwords ? "link.extRemoveVault" : of.folder ? "link.extRemoveFolder" : "link.extRemoveApp")}</small></p>
              <div className="extension-end">
                <button type="button" className="extension-quiet" disabled={!!busy} onClick={() => setLeaving(false)}>{t("link.extKeep")}</button>
                <button type="button" className="extension-remove" disabled={!!busy} onClick={() => void extensions.remove(of.id)}>
                  {busy === of.id ? <Loader2 size={14} className="session-browser-spin" /> : t("link.extRemove")}</button>
              </div>
            </>
          ) : <div className="extension-end"><button type="button" className="extension-remove" disabled={!!busy} onClick={() => setLeaving(true)}>{t("link.extRemoveAsk")}</button></div>}
        </div>
      )}
    </div>
  );
}

/** Stands in place of the page. */
export function ExtensionPanel({ tab, onClose }: { tab: NativeTab | null; onClose: () => void }) {
  const t = useT();
  const login = useBrowserLogin();
  const { data, busy, error } = useBrowserExtensions();
  const [wanted, setWanted] = useState<FoundExtension | null>(null);
  useFreshExtensions();
  useEffect(() => () => void extensions.forgetError(), []);
  if (!data) return <div className="profile-panel" />;
  if (data.tooOld) {
    return (
      <div className="profile-panel">
        <section className="profile-card extension-old" aria-label={t("link.ext")}>
          <span className="extension-icon"><Puzzle size={22} /></span>
          <div className="profile-head"><h3>{t("link.extOldTitle")}</h3><p>{t("link.extOldHint", { version: data.tooOld })}</p></div>
          <button type="button" className="profile-use" onClick={() => extensions.open("update")}>{t("link.extOldOpen")}</button>
          <hr />
          <p className="profile-note">{t("link.extOldChrome")}</p>
          <button type="button" className="profile-action" disabled={!tab || !canLogin(tab.url) || (!!login && login.step !== "failed")}
            onClick={() => { if (tab) void startLogin(tab.id); onClose(); }}><ExternalLink size={15} />{t("link.profileWindow")}</button>
        </section>
      </div>
    );
  }
  if (wanted) return <div className="profile-panel"><Consent of={wanted} onDone={() => { extensions.forgetError(); setWanted(null); }} /></div>;
  const { added, found } = data;
  const none = !added.length && !found.length;
  return (
    <div className="profile-panel">
      <section className="profile-card" aria-label={t("link.ext")}>
        <div className="profile-head"><h3>{t("link.ext")}</h3><p>{t(added.length ? "link.extUpdates" : "link.extHint")}</p></div>
        {added.length > 0 && <div className="profile-rows">{added.map((e) => <Row key={e.id} of={e} />)}</div>}
        {found.length > 0 && <h4 className="extension-part">{t("link.extFound")}</h4>}
        {found.length > 0 && (
          <div className="profile-rows">
            {found.map((e) => (
              <div key={e.path} className="profile-row">
                <Icon of={e} />
                <div><strong>{e.name}</strong><small>{[e.passwords ? t("link.extPasswords") : e.about, e.maker].filter(Boolean).join(" · ")}</small></div>
                <button type="button" className="profile-use" aria-label={`${t("link.extAddShort")}: ${e.name}`} disabled={!!busy} onClick={() => { extensions.forgetError(); setWanted(e); }}>{t("link.extAddShort")}</button>
              </div>
            ))}
          </div>
        )}
        {none && (
          <>
            <div className="profile-rows">
              <div className="profile-row">
                <Icon of={{ icon: null, passwords: true }} />
                <div><strong>Bitwarden</strong><small className="extension-whole">{t("link.extMissing")}</small></div>
                <button type="button" className="profile-use" onClick={() => extensions.open("store")}>{t("link.extStore")}</button>
              </div>
            </div>
            <p className="profile-note">{t("link.extMissingHint")}</p>
          </>
        )}
        {error && <p className="profile-note" role="alert">{error}</p>}
        <hr />
        <button type="button" className="profile-action" disabled={!!busy} onClick={() => void extensions.folder().then((picked) => picked && setWanted(picked))}><FolderOpen size={15} />{t("link.extFolder")}</button>
      </section>
    </div>
  );
}
