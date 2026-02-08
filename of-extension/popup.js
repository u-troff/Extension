// popup.js — Controls the extension popup UI.

(function () {
  'use strict';

  const statusBadge = document.getElementById('status-badge');
  const totalCount = document.getElementById('total-count');
  const postsViewed = document.getElementById('posts-viewed');
  const analyticsCollected = document.getElementById('analytics-collected');
  const lastActivity = document.getElementById('last-activity');
  const categoryList = document.getElementById('category-list');
  const btnExport = document.getElementById('btn-export');
  const btnExportBackend = document.getElementById('btn-export-backend');
  const btnClear = document.getElementById('btn-clear');

  // ── Time formatting ─────────────────────────────────────────────────
  function timeAgo(iso) {
    if (!iso) return '—';
    const diff = Date.now() - new Date(iso).getTime();
    const secs = Math.floor(diff / 1000);
    if (secs < 5) return 'just now';
    if (secs < 60) return `${secs}s ago`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m ago`;
  }

  // ── Check if active tab is a supported site ─────────────────────────
  const SUPPORTED_HOSTS = ['onlyfans.com', 'reddit.com', 'x.com', 'twitter.com'];

  function getSiteName(url) {
    try {
      const hostname = new URL(url).hostname;
      for (const host of SUPPORTED_HOSTS) {
        if (hostname.includes(host)) return host;
      }
    } catch (_) { }
    return null;
  }

  async function checkStatus() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const site = tab && tab.url ? getSiteName(tab.url) : null;
      if (site) {
        statusBadge.textContent = `Intercepting on ${site}`;
        statusBadge.className = 'status-badge status-active';
      } else {
        statusBadge.textContent = 'Navigate to a supported site';
        statusBadge.className = 'status-badge status-inactive';
      }
    } catch (_) {
      statusBadge.textContent = 'Navigate to a supported site';
      statusBadge.className = 'status-badge status-inactive';
    }
  }

  // ── Render stats ────────────────────────────────────────────────────
  function renderStats(stats) {
    totalCount.textContent = stats.totalIntercepted.toLocaleString();
    postsViewed.textContent = (stats.postsViewed || 0).toLocaleString();
    analyticsCollected.textContent = (stats.analyticsCollected || 0).toLocaleString();
    lastActivity.textContent = timeAgo(stats.lastActivity);

    const cats = Object.entries(stats.byCategory || {});
    if (cats.length === 0) {
      categoryList.innerHTML = '<div class="empty-state">No data captured yet</div>';
      return;
    }

    // Sort by count descending
    cats.sort((a, b) => b[1] - a[1]);

    categoryList.innerHTML = cats.map(([name, count]) =>
      `<div class="cat-row">
        <span class="cat-name">${name}</span>
        <span class="cat-count">${count}</span>
      </div>`
    ).join('');
  }

  // ── Fetch and render ────────────────────────────────────────────────
  async function refresh() {
    checkStatus();

    chrome.runtime.sendMessage({ action: 'GET_STATS' }, (response) => {
      if (chrome.runtime.lastError) return;
      if (response && response.stats) {
        renderStats(response.stats);
      }
    });
  }

  // ── Export (Backend-Ready Format) ──────────────────────────────────
  btnExport.addEventListener('click', () => {
    btnExport.textContent = 'Exporting...';
    btnExport.disabled = true;

    chrome.runtime.sendMessage({ action: 'EXPORT_DATA' }, (response) => {
      if (chrome.runtime.lastError || !response) {
        btnExport.textContent = 'Export Failed';
        setTimeout(() => {
          btnExport.textContent = 'Export JSON';
          btnExport.disabled = false;
        }, 2000);
        return;
      }

      // Response.data is already in backend-ready format from background.js
      const blob = new Blob([JSON.stringify(response.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

      chrome.downloads.download({
        url: url,
        filename: `myfans-backend-ready-${timestamp}.json`,
        saveAs: true,
      }, () => {
        URL.revokeObjectURL(url);
        btnExport.textContent = 'Exported!';
        setTimeout(() => {
          btnExport.textContent = 'Export (Debug)';
          btnExport.disabled = false;
        }, 2000);
      });
    });
  });

  // ── Export (Backend Preview) ────────────────────────────────────────
  btnExportBackend.addEventListener('click', () => {
    btnExportBackend.textContent = 'Exporting...';
    btnExportBackend.disabled = true;

    chrome.runtime.sendMessage({ action: 'EXPORT_DATA_BACKEND_ONLY' }, (response) => {
      if (chrome.runtime.lastError || !response) {
        btnExportBackend.textContent = 'Export Failed';
        setTimeout(() => {
          btnExportBackend.textContent = 'Export (Backend)';
          btnExportBackend.disabled = false;
        }, 2000);
        return;
      }

      const blob = new Blob([JSON.stringify(response.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

      chrome.downloads.download({
        url: url,
        filename: `myfans-backend-preview-${timestamp}.json`,
        saveAs: true,
      }, () => {
        URL.revokeObjectURL(url);
        btnExportBackend.textContent = 'Exported!';
        setTimeout(() => {
          btnExportBackend.textContent = 'Export (Backend)';
          btnExportBackend.disabled = false;
        }, 2000);
      });
    });
  });

  // ── Clear ───────────────────────────────────────────────────────────
  btnClear.addEventListener('click', () => {
    if (!confirm('Clear all intercepted data? This cannot be undone.')) return;

    chrome.runtime.sendMessage({ action: 'CLEAR_DATA' }, () => {
      refresh();
    });
  });

  // ── Auto-refresh ────────────────────────────────────────────────────
  refresh();
  setInterval(refresh, 2000);
})();
