# Probe: browser extensions in Desk's built-in browser

Not a part of Desk and not built with it. It answers one question: does a real extension, Bitwarden, work in the web
view that `native_browser.rs` uses? Run on 2026-12-26, macOS 27.2.1, wry 0.57.1, Bitwarden 2026.11.

## Answer

Yes, on a Mac, through Apple's `WKWebExtensionController`, with the Safari build of Bitwarden.

| Bitwarden build | Loads | Popup | Signs in | Fills |
| --- | --- | --- | --- | --- |
| Safari (`safari.appex`) | yes | yes | yes | yes, from the popup and with the `autofill_login` command |
| Firefox (GitHub zip) | yes | yes | no: `Symbol.dispose is not defined` | not reached |
| Chrome (GitHub zip) | yes | yes | not tried | not tried; `chrome.scripting.ExecutionWorld` is missing in WebKit |

The Chrome and Firefox builds leave out the polyfills that WebKit still needs (`apps/browser/webpack.base.js`, 2026.11.2).

What Desk has to do:

- Give wry a `WKWebViewConfiguration` with the controller **and** the data store: wry ignores `data_store_identifier`
  when it gets a ready configuration.
- Let extension pages say they are Safari (`applicationNameForUserAgent`). Without it Bitwarden stops at
  `this.device.toString`.
- Answer native messages. Bitwarden sends `sleep` in a loop and expects the answer after ten seconds; an answer at once
  takes a whole processor. `copyToClipboard`, `readFromClipboard`, `downloadFile` and the biometrics commands come the
  same way. The list is `SafariWebExtensionHandler.swift` in bitwarden/clients.
- Keep `uniqueIdentifier` the same between starts. Then the account stays, and the vault is locked after a restart.
- Use one controller for all tabs. One Bitwarden served two tabs that had separate cookies.

Not checked:

- The icon inside a field. Bitwarden adds its elements, but the page of the probe counts as hidden, so nothing shows.
- The real Bitwarden server, two-step sign-in, passkeys, Touch ID (needs Bitwarden's own keychain items).
- macOS 15.4, the oldest version with this API according to Apple's headers. No such machine was at hand.
- Removing the data of an extension, and windows that a page opens.

Windows: WebView2 loads unpacked extensions (`AddBrowserExtension`), but has no way to show the popup of one
(MicrosoftEdge/WebView2Feedback#5805, open). Read, not tried.

Licence: Bitwarden's client is GPL-3.0 (parts under the Bitwarden License), Desk is MIT, and the name and logo are
trademarks. Desk does not ship it: the person installs it from the App Store and Desk reads the extension from there.

## Run

```sh
cargo build
node check.mjs target/debug/desk-web-extension-probe    # 14 checks with test-extension/, nothing to download
```

By hand: start the binary with `--port=8899`, then send `POST` requests with the header `X-Probe: <key>`; the key is in the
first line of the output and is new for each run.

| Path | What it does |
| --- | --- |
| `/load?dir=…&id=…` | loads a folder or an `.appex`; `grant=no` allows nothing, `also=nativeMessaging` allows an optional permission |
| `/unload`, `/state`, `/quit` | unloads; shows permissions, errors and what the extension asked the app for; ends |
| `/action`, `/close-popup` | presses the button of the extension; closes its popup |
| `/tab?n=1` | brings the other tab to the front |
| `/command?id=autofill_login` | runs a keyboard command; an unknown id lists them |
| `/js?in=page`, `in=popup` | runs the body as an async function that returns text |
| `/picture?in=popup&file=…`, `/click?x=…&y=…` | saves a PNG; clicks without moving the real pointer |

## Bitwarden without a real account

The Safari build is in the `.pkg.archive` of a `desktop-v…` release of bitwarden/clients
(`Bitwarden.app/Contents/PlugIns/safari.appex`); compare the checksum with the release and unpack it, do not install it.
`fake-vault.mjs` is a server with one made-up account. Bitwarden accepts only HTTPS servers, so `http-copy.mjs` makes a
copy of `safari.appex/Contents/Resources` with that single condition relaxed. Signing in and filling were checked with
this copy; the untouched signed bundle was checked up to its popup.

Set the server **before** signing in, in the popup, then unload and load again. Otherwise the made-up account goes to
the real bitwarden.com:

```js
await browser.storage.local.set({ global_environment_environment: { __json__: true,
  value: JSON.stringify({ region: 'Self-hosted', urls: { base: 'http://localhost:9977' } }) } });
```

The probe keeps its data in `~/Library/WebKit/desk-web-extension-probe`; delete it afterwards.
