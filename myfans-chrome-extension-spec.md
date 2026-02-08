# MyFans OnlyFans Chrome Extension — Build Spec

## Purpose

Chrome extension that intercepts OnlyFans API responses from the browser and logs them to the console and exports to JSON. This is a proof-of-concept. It does NOT make its own API calls — it passively reads responses from calls OnlyFans already makes when a user navigates the site.

## Technical Constraints

- Chrome Manifest V3 (not V2)
- Vanilla JavaScript only — no build tools, no frameworks, no bundler
- Minimal permissions: `storage`, `activeTab`
- Host permission: `https://onlyfans.com/*`

## Architecture

Three execution contexts communicate via message passing:

1. **Injected page script** (`injected.js`) — runs in the OnlyFans page context. Monkey-patches `window.fetch` and `XMLHttpRequest.prototype` to intercept API response bodies. Sends intercepted data to the content script via `window.postMessage`.

2. **Content script** (`content.js`) — runs in Chrome's content script sandbox. Injects `injected.js` into the page on `document_start`. Listens for `window.postMessage` from the injected script and forwards data to the background via `chrome.runtime.sendMessage`.

3. **Background service worker** (`background.js`) — receives all intercepted data. Logs formatted output to its own console. Buffers data and periodically flushes to `chrome.storage.local`. Serves data to the popup for display and export.

Data flow: `OnlyFans page fetch → injected.js intercepts → postMessage → content.js relays → chrome.runtime.sendMessage → background.js stores and logs`

## File Structure

```
of-extension/
├── manifest.json
├── injected.js          # Page-context interceptor
├── content.js           # Bridge script
├── background.js        # Service worker — logging, storage, export
├── popup.html           # Extension popup UI
├── popup.js             # Popup logic
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

## manifest.json Requirements

- `manifest_version`: 3
- `content_scripts`: load `content.js` on `https://onlyfans.com/*` at `document_start`
- `web_accessible_resources`: expose `injected.js` to `https://onlyfans.com/*` so content script can inject it
- `background.service_worker`: `background.js`
- `action.default_popup`: `popup.html`

## injected.js — Interceptor Behavior

Must run inside the page context (not the content script sandbox) so it can access the page's `fetch` and `XMLHttpRequest`.

**Fetch patching:**
- Store reference to original `window.fetch`
- Replace `window.fetch` with a wrapper that calls the original, clones the response, reads the body, and posts it via `window.postMessage` if the URL matches an interesting pattern
- Always return the original response to the caller unmodified

**XHR patching:**
- Override `XMLHttpRequest.prototype.open` to capture method and URL
- Override `XMLHttpRequest.prototype.send` to attach a `load` event listener that reads `responseText` for matching URLs
- Always call original methods so page behavior is unchanged

**URL matching — intercept these endpoint patterns:**

| Category | URL pattern (substring match on pathname) |
|---|---|
| earnings | `/api2/v2/earnings` |
| payouts | `/api2/v2/payouts`, `/api2/v2/payout-requests` |
| subscribers | `/api2/v2/subscriptions`, `/api2/v2/subscribers`, `/api2/v2/lists` |
| analytics | `/api2/v2/statistics`, `/api2/v2/chart` |
| content | `/api2/v2/posts`, `/api2/v2/media`, `/api2/v2/stories`, `/api2/v2/vaults` |
| messages | `/api2/v2/chats`, `/api2/v2/messages` |
| profile | `/api2/v2/users/me`, `/api2/v2/users/` |
| transactions | `/api2/v2/transactions` |

**postMessage format:**

```json
{
  "type": "__MYFANS_INTERCEPTED__",
  "payload": {
    "timestamp": "ISO 8601",
    "method": "GET|POST|etc",
    "url": "full URL",
    "category": "earnings|subscribers|etc",
    "pathname": "/api2/v2/earnings",
    "queryParams": "?start=...&end=...",
    "status": 200,
    "responseBody": {},
    "interceptedVia": "fetch|xhr",
    "responseSizeBytes": 1234
  }
}
```

## content.js — Bridge Behavior

- On load: create a `<script>` element with `src` set to `chrome.runtime.getURL('injected.js')`, append to `document.head`, remove the element after it loads
- Listen for `window.message` events where `event.data.type === '__MYFANS_INTERCEPTED__'` and `event.source === window`
- Forward `event.data.payload` to the background via `chrome.runtime.sendMessage({ action: 'API_INTERCEPTED', data: payload })`
- Respond to `GET_STATUS` messages from the popup with `{ active: true, messagesIntercepted: count, url: location.href }`

## background.js — Storage and Logging Behavior

**Message handlers:**
- `API_INTERCEPTED`: process and store intercepted data
- `GET_STATS`: return current session statistics
- `EXPORT_DATA`: flush buffer then return all stored data as JSON
- `CLEAR_DATA`: wipe storage and reset stats

**Data buffering:**
- Hold intercepted items in an in-memory array
- Flush to `chrome.storage.local` every 5 seconds or when buffer reaches 50 items
- Keep a rolling window of the last 500 items in storage (drop oldest when exceeded)

**Session stats to track:**
- `totalIntercepted`: running count
- `byCategory`: object mapping category name to count
- `lastActivity`: timestamp of most recent intercept
- `startedAt`: when service worker started

**Console logging:**
- Log every intercepted call with: timestamp, category, method, pathname, query params, HTTP status, response size
- Print a summary of the response body (key fields vary by category — e.g. for earnings show `total`, `net`, `tips`; for subscribers show array length; for profile show `name`, `username`)
- Include the full response body in a collapsed console group for deep inspection

## popup.html / popup.js — UI Behavior

Dark theme popup (360px wide) showing:
- Status badge: green "Intercepting on OnlyFans" if active tab is onlyfans.com, orange "Navigate to OnlyFans to start" otherwise
- Total intercepted count
- Time since last activity
- Category breakdown with counts sorted by highest first
- Export JSON button: triggers `EXPORT_DATA` message, creates a Blob, downloads via `chrome.downloads.download` as `myfans-intercepted-{timestamp}.json`
- Clear button: triggers `CLEAR_DATA` after confirmation

Auto-refreshes every 2 seconds while open.

## What This Extension Does NOT Do

- Does not make its own API calls to OnlyFans
- Does not modify any OnlyFans page content or behavior
- Does not send data to any external server (POC only — backend sync is a future addition)
- Does not store credentials or auth tokens
- Does not require any build step — load unpacked directly into Chrome
