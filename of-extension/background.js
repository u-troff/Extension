// background.js — Service worker that receives intercepted data, logs it, buffers, and stores.

(function () {
  'use strict';

  // ── State ───────────────────────────────────────────────────────────
  const MAX_STORED = 500;
  const FLUSH_INTERVAL_MS = 5000;
  const FLUSH_THRESHOLD = 50;

  let buffer = [];
  let stats = {
    totalIntercepted: 0,
    byCategory: {},
    postsViewed: 0,       // NEW: Track parsed post views
    analyticsCollected: 0, // NEW: Track analytics data points
    lastActivity: null,
    startedAt: new Date().toISOString(),
  };

  // ── Flush buffer to chrome.storage.local ────────────────────────────
  async function flushBuffer() {
    if (buffer.length === 0) return;

    const toFlush = buffer.splice(0);

    try {
      const result = await chrome.storage.local.get({ interceptedData: [] });
      let stored = result.interceptedData;
      stored.push(...toFlush);

      // Keep rolling window
      if (stored.length > MAX_STORED) {
        stored = stored.slice(stored.length - MAX_STORED);
      }

      await chrome.storage.local.set({
        interceptedData: stored,
        stats: stats,
      });
    } catch (err) {
      console.error('[MyFans] Storage flush failed:', err);
      // Put items back for next flush attempt
      buffer.unshift(...toFlush);
    }
  }

  // Periodic flush
  setInterval(flushBuffer, FLUSH_INTERVAL_MS);

  // ── Console logging helpers ─────────────────────────────────────────
  function summarize(category, body) {
    if (!body || typeof body !== 'object') return 'No parseable body';

    switch (category) {
      case 'earnings':
        return `total=${body.total ?? '?'}, net=${body.net ?? '?'}, tips=${body.tips ?? '?'}`;
      case 'subscribers':
        return Array.isArray(body) ? `${body.length} items` : `count=${body.count ?? body.length ?? '?'}`;
      case 'profile':
        return `name=${body.name ?? '?'}, username=${body.username ?? '?'}`;
      case 'messages':
        return Array.isArray(body?.list) ? `${body.list.length} messages` : (Array.isArray(body) ? `${body.length} items` : 'object');
      case 'content':
        return Array.isArray(body?.list) ? `${body.list.length} posts/media` : (Array.isArray(body) ? `${body.length} items` : 'object');
      case 'analytics':
        return JSON.stringify(body).substring(0, 120) + '...';
      case 'payouts':
        return Array.isArray(body) ? `${body.length} payout records` : 'object';
      case 'transactions':
        return Array.isArray(body) ? `${body.length} transactions` : 'object';
      default:
        return 'object';
    }
  }

  function logIntercept(payload) {
    const { timestamp, category, method, pathname, queryParams, status, responseSizeBytes, responseBody } = payload;
    const size = responseSizeBytes > 1024
      ? `${(responseSizeBytes / 1024).toFixed(1)} KB`
      : `${responseSizeBytes} B`;

    console.groupCollapsed(
      `[MyFans] %c${category.toUpperCase()}%c ${method} ${pathname}${queryParams || ''} — ${status} (${size})`,
      'color: #00bcd4; font-weight: bold',
      'color: inherit'
    );
    console.log('Timestamp:', timestamp);
    console.log('Summary:', summarize(category, responseBody));
    console.log('Full response:', responseBody);
    console.groupEnd();
  }

  // ── Message handlers ────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.action) {
      case 'API_INTERCEPTED': {
        const payload = message.data;

        // Update stats
        stats.totalIntercepted++;
        stats.byCategory[payload.category] = (stats.byCategory[payload.category] || 0) + 1;
        stats.lastActivity = payload.timestamp;

        // Track parsed data
        if (payload.extractedData) {
          if (payload.extractedData.type === 'post_views') {
            stats.postsViewed += payload.extractedData.posts?.length || 0;
          } else if (payload.extractedData.type === 'post_detail') {
            stats.postsViewed++;
          } else if (payload.extractedData.type === 'analytics') {
            stats.analyticsCollected++;
          }
        }

        // Log to service worker console
        logIntercept(payload);

        // Buffer
        buffer.push(payload);
        if (buffer.length >= FLUSH_THRESHOLD) {
          flushBuffer();
        }

        sendResponse({ ok: true });
        break;
      }

      case 'GET_STATS': {
        sendResponse({ stats });
        break;
      }

      case 'EXPORT_DATA': {
        flushBuffer().then(async () => {
          const result = await chrome.storage.local.get({ interceptedData: [] });

          // Create backend-ready export format
          const backendReadyData = {
            metadata: {
              exportedAt: new Date().toISOString(),
              version: '1.0',
              totalRecords: result.interceptedData.length,
              stats: stats,
            },
            // Separate parsed data for easy backend ingestion
            parsedData: {
              posts: [],
              analytics: [],
            },
            // Full raw data for debugging
            rawInterceptions: result.interceptedData,
          };

          // Extract all parsed data
          result.interceptedData.forEach(item => {
            if (item.extractedData) {
              if (item.extractedData.type === 'post_views') {
                backendReadyData.parsedData.posts.push(...item.extractedData.posts);
              } else if (item.extractedData.type === 'post_detail') {
                backendReadyData.parsedData.posts.push(item.extractedData);
              } else if (item.extractedData.type === 'analytics' || item.extractedData.type === 'post_statistics') {
                backendReadyData.parsedData.analytics.push(item.extractedData);
              }
            }
          });

          sendResponse({ data: backendReadyData, stats });
        });
        return true; // keep channel open for async response
      }

      case 'EXPORT_DATA_BACKEND_ONLY': {
        flushBuffer().then(async () => {
          const result = await chrome.storage.local.get({ interceptedData: [] });

          // Backend-only mode: ONLY parsed data, no raw interceptions
          const backendOnlyData = {
            metadata: {
              exportedAt: new Date().toISOString(),
              version: '1.0',
              exportMode: 'backend-only',
              totalRecords: result.interceptedData.length,
              stats: stats,
            },
            parsedData: {
              posts: [],
              analytics: [],
            },
          };

          // Extract only parsed data
          result.interceptedData.forEach(item => {
            if (item.extractedData) {
              if (item.extractedData.type === 'post_views') {
                backendOnlyData.parsedData.posts.push(...item.extractedData.posts);
              } else if (item.extractedData.type === 'post_detail') {
                backendOnlyData.parsedData.posts.push(item.extractedData);
              } else if (item.extractedData.type === 'analytics' || item.extractedData.type === 'post_statistics') {
                backendOnlyData.parsedData.analytics.push(item.extractedData);
              }
            }
          });

          sendResponse({ data: backendOnlyData, stats });
        });
        return true; // keep channel open for async response
      }

      case 'CLEAR_DATA': {
        buffer = [];
        stats = {
          totalIntercepted: 0,
          byCategory: {},
          postsViewed: 0,
          analyticsCollected: 0,
          lastActivity: null,
          startedAt: new Date().toISOString(),
        };
        chrome.storage.local.set({ interceptedData: [], stats }).then(() => {
          sendResponse({ ok: true });
        });
        return true;
      }
    }
  });

  // Restore stats on startup
  chrome.storage.local.get({ stats: null }).then(result => {
    if (result.stats) {
      stats = { ...result.stats, startedAt: new Date().toISOString() };
    }
  });

  console.log('[MyFans] Background service worker started');
})();
