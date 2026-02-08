// content.js — Bridge between the page-context interceptor and the background service worker.
// Runs in Chrome's content script sandbox.

(function () {
  'use strict';

  let messagesIntercepted = 0;

  // ── Inject the page-context interceptor ─────────────────────────────
  const script = document.createElement('script');
  script.src = chrome.runtime.getURL('injected.js');
  script.onload = () => script.remove();
  (document.head || document.documentElement).appendChild(script);

  // ── Listen for intercepted data from injected.js ────────────────────
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.type !== '__MYFANS_INTERCEPTED__') return;

    messagesIntercepted++;

    // Send to background worker with error handling
    try {
      chrome.runtime.sendMessage({
        action: 'API_INTERCEPTED',
        data: event.data.payload,
      }, (response) => {
        // Handle extension context invalidation
        if (chrome.runtime.lastError) {
          console.warn('[myFans] Extension reloaded, refreshing page...');
          // Extension was reloaded - page needs refresh
          location.reload();
        }
      });
    } catch (error) {
      // Extension context invalidated - reload page
      console.warn('[myFans] Extension context lost:', error.message);
      location.reload();
    }
  });

  // ── Respond to status requests from the popup ───────────────────────
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.action === 'GET_STATUS') {
      sendResponse({
        active: true,
        messagesIntercepted: messagesIntercepted,
        url: location.href,
      });
    }
  });
})();
