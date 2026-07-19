/*
 * popup.js — browser-action popup controller.
 *
 * - Reads quick stats from the active tab by injecting a self-contained
 *   collector (chrome.scripting) — needs no persisted content script.
 * - Toggles the in-page overlay by messaging the background service worker,
 *   which performs the on-demand injection.
 *
 * All work is gated on the activeTab permission granted when the user opens
 * this popup, so nothing runs until the user asks for it.
 */
'use strict';

const toggleBtn = document.getElementById('toggle-overlay');
const toggleLabel = toggleBtn.querySelector('.btn-label');
const statsNote = document.getElementById('stats-note');
const out = {
  req: document.getElementById('s-req'),
  bytes: document.getElementById('s-bytes'),
  block: document.getElementById('s-block'),
  third: document.getElementById('s-third'),
};

const RESTRICTED = /^(chrome|edge|about|devtools|view-source|chrome-extension|moz-extension):/i;

/** Injected into the page — must be fully self-contained (no closures). */
function collectStats() {
  try {
    const origin = location.origin;
    const res = performance.getEntriesByType('resource');
    let bytes = 0;
    const origins = new Set();
    for (const r of res) {
      bytes += r.transferSize || 0;
      try {
        const o = new URL(r.name).origin;
        if (o !== origin) origins.add(o);
      } catch (e) {
        /* ignore unparseable */
      }
    }
    let blocking = 0;
    const head = document.head;
    if (head) {
      head.querySelectorAll('link[rel~="stylesheet"]').forEach((l) => {
        const media = l.media;
        if (!l.disabled && (!media || media === 'all' || matchMedia(media).matches)) blocking++;
      });
      head.querySelectorAll('script[src]').forEach((s) => {
        if (!s.async && !s.defer && s.type !== 'module') blocking++;
      });
    }
    return { ok: true, requests: res.length, bytes, blocking, thirdParty: origins.size };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return (i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + u[i];
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadStats() {
  let tab;
  try {
    tab = await getActiveTab();
  } catch (e) {
    statsNote.textContent = 'Cannot read the active tab.';
    return;
  }
  if (!tab || (tab.url && RESTRICTED.test(tab.url))) {
    statsNote.textContent = 'Stats and overlay are unavailable on browser and extension pages.';
    toggleBtn.disabled = true;
    return;
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: collectStats,
    });
    const r = results && results[0] && results[0].result;
    if (r && r.ok) {
      out.req.textContent = String(r.requests);
      out.bytes.textContent = fmtBytes(r.bytes);
      out.block.textContent = String(r.blocking);
      out.third.textContent = String(r.thirdParty);
      statsNote.textContent =
        'From this tab’s Resource Timing. Reload the page if it looks incomplete.';
    } else {
      statsNote.textContent = 'Could not read performance data on this page.';
    }
  } catch (e) {
    statsNote.textContent = 'This page does not allow inspection.';
    toggleBtn.disabled = true;
  }
}

function setPressed(visible) {
  toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
  toggleLabel.textContent = visible ? 'Hide on-page overlay' : 'Show on-page overlay';
}

async function toggleOverlay() {
  let tab;
  try {
    tab = await getActiveTab();
  } catch (e) {
    return;
  }
  if (!tab) return;
  toggleBtn.disabled = true;
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'WFI_TOGGLE_OVERLAY', tabId: tab.id });
    if (resp && resp.ok) {
      setPressed(!!resp.visible);
    } else {
      statsNote.textContent = (resp && resp.error) || 'Could not inject the overlay here.';
    }
  } catch (e) {
    statsNote.textContent = 'Could not inject the overlay here.';
  } finally {
    toggleBtn.disabled = false;
  }
}

async function refreshOverlayState() {
  try {
    const tab = await getActiveTab();
    if (!tab || (tab.url && RESTRICTED.test(tab.url))) return;
    const resp = await chrome.runtime.sendMessage({ type: 'WFI_OVERLAY_STATE', tabId: tab.id });
    if (resp && resp.ok) setPressed(!!resp.visible);
  } catch (e) {
    /* overlay not present yet — leave default */
  }
}

toggleBtn.addEventListener('click', toggleOverlay);
loadStats();
refreshOverlayState();
