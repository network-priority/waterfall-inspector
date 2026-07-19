/*
 * priority.js — computes an ESTIMATED browser fetch priority for a resource.
 *
 * IMPORTANT: The browser's real internal priority (the value the network stack
 * schedules on) is NOT exposed to page JavaScript. This module therefore
 * COMPUTES an estimate from documented heuristics. In the DevTools panel a
 * browser-reported value (HAR `_priority`) is used when present and this
 * estimate is the fallback.
 *
 * Heuristic references (concepts, not code):
 *  - Chrome's resource priorities and the preload scanner
 *    (see network-priority.com: "Understanding browser resource priority queues").
 *  - Render-blocking CSS/JS in <head> are fetched at the highest priorities
 *    (see "Render-blocking resource identification").
 *  - `fetchpriority` / Priority Hints let authors nudge a resource up or down
 *    (see "fetchpriority attribute & Priority Hints").
 *
 * Rough model this mirrors (Blink defaults, simplified):
 *   Document / navigation .................. Highest
 *   CSS in <head> (render-blocking) ........ Highest
 *   CSS non-blocking (media/print, late) ... Medium
 *   Fonts .................................. High
 *   Blocking <script> in <head> ............ High
 *   async/defer/injected <script> .......... Low
 *   Image (LCP candidate / fetchpriority) .. High
 *   Image (in-flow, default) ............... Low
 *   Image (loading=lazy / offscreen) ....... Lowest
 *   XHR / fetch ............................ High
 *   beacon / ping .......................... Lowest
 *   media (audio/video) .................... Low
 *   everything else ........................ Medium
 * `fetchpriority=high|low` then nudges the result up or down one step.
 */
(function (root) {
  'use strict';

  const WFI = (root.WFI = root.WFI || {});
  const fmt = WFI.format || {};

  // Priority levels, ranked lowest(1) → highest(5). Colours are drawn from the
  // earthy olive/moss + warm gold/copper family used across the UI.
  const LEVELS = {
    HIGHEST: { key: 'highest', label: 'Highest', rank: 5, color: '#8b2e2e' },
    HIGH: { key: 'high', label: 'High', rank: 4, color: '#b87333' },
    MEDIUM: { key: 'medium', label: 'Medium', rank: 3, color: '#b8860b' },
    LOW: { key: 'low', label: 'Low', rank: 2, color: '#6b8e3d' },
    LOWEST: { key: 'lowest', label: 'Lowest', rank: 1, color: '#8a9a5b' },
  };

  const BY_RANK = [null, LEVELS.LOWEST, LEVELS.LOW, LEVELS.MEDIUM, LEVELS.HIGH, LEVELS.HIGHEST];

  function extOf(url) {
    return fmt.ext ? fmt.ext(url) : '';
  }

  function bump(level, steps) {
    const r = Math.max(1, Math.min(5, level.rank + steps));
    return BY_RANK[r];
  }

  /**
   * Map a browser-reported priority string (Chrome HAR `_priority`) to a level.
   * @param {string} p
   * @returns {object|null}
   */
  function fromReported(p) {
    if (!p) return null;
    switch (String(p).toLowerCase().replace(/\s+/g, '')) {
      case 'veryhigh':
      case 'highest':
        return LEVELS.HIGHEST;
      case 'high':
        return LEVELS.HIGH;
      case 'medium':
        return LEVELS.MEDIUM;
      case 'low':
        return LEVELS.LOW;
      case 'verylow':
      case 'lowest':
        return LEVELS.LOWEST;
      default:
        return null;
    }
  }

  /**
   * Classify a resource into a coarse "kind" from the best signal available.
   * @param {object} d descriptor
   * @returns {string}
   */
  function kindOf(d) {
    const rt = (d.resourceType || '').toLowerCase();
    const it = (d.initiatorType || '').toLowerCase();
    const as = (d.as || '').toLowerCase();
    const url = d.url || '';
    const e = extOf(url);

    if (rt === 'document' || it === 'navigation') return 'document';
    if (rt === 'font' || as === 'font' || /(woff2?|ttf|otf|eot)/.test(e)) return 'font';
    if (rt === 'stylesheet' || as === 'style' || e === 'css' || d.rel === 'stylesheet') return 'css';
    if (rt === 'script' || it === 'script' || as === 'script' || e === 'js' || e === 'mjs') return 'script';
    if (
      rt === 'image' ||
      it === 'img' ||
      as === 'image' ||
      /(png|jpe?g|gif|webp|avif|svg|ico|bmp)/.test(e)
    )
      return 'image';
    if (rt === 'xhr' || rt === 'fetch' || it === 'xmlhttprequest' || it === 'fetch') return 'xhr';
    if (it === 'beacon' || it === 'ping' || rt === 'beacon' || rt === 'ping') return 'beacon';
    if (rt === 'media' || it === 'video' || it === 'audio' || /(mp4|webm|mp3|ogg|m4a|mov)/.test(e))
      return 'media';
    return 'other';
  }

  /**
   * Compute an estimated priority.
   *
   * @param {object} d Descriptor with any of:
   *   initiatorType, resourceType, url, rel, as,
   *   fetchPriority ('high'|'low'|''),
   *   renderBlocking (bool)  — sync CSS/JS in <head>
   *   asyncDefer (bool)      — script has async or defer
   *   lazy (bool)            — loading="lazy" / offscreen
   *   lcpCandidate (bool)    — plausibly the LCP element
   *   reportedPriority (str) — browser value if known (HAR _priority)
   * @returns {{level: object, reasons: string[], estimated: boolean}}
   */
  function compute(d) {
    d = d || {};
    const reasons = [];
    const fp = (d.fetchPriority || '').toLowerCase();

    // 1) If the browser told us, trust it (DevTools/HAR path).
    const reported = fromReported(d.reportedPriority);
    if (reported) {
      reasons.push('Browser-reported priority');
      if (fp === 'high' || fp === 'low') reasons.push('fetchpriority="' + fp + '"');
      return { level: reported, reasons, estimated: false };
    }

    // 2) Estimate from the resource kind.
    const kind = kindOf(d);
    let level = LEVELS.MEDIUM;

    switch (kind) {
      case 'document':
        level = LEVELS.HIGHEST;
        reasons.push('Main document');
        break;
      case 'css':
        if (d.renderBlocking) {
          level = LEVELS.HIGHEST;
          reasons.push('Render-blocking stylesheet in <head>');
        } else {
          level = LEVELS.MEDIUM;
          reasons.push('Non-blocking / late stylesheet');
        }
        break;
      case 'font':
        level = LEVELS.HIGH;
        reasons.push('Font');
        break;
      case 'script':
        if (d.asyncDefer) {
          level = LEVELS.LOW;
          reasons.push('async/defer script');
        } else if (d.renderBlocking) {
          level = LEVELS.HIGH;
          reasons.push('Render-blocking script in <head>');
        } else {
          level = LEVELS.LOW;
          reasons.push('Dynamically injected / body script');
        }
        break;
      case 'image':
        if (d.lazy) {
          level = LEVELS.LOWEST;
          reasons.push('Lazy-loaded / offscreen image');
        } else if (d.lcpCandidate) {
          level = LEVELS.HIGH;
          reasons.push('Likely LCP / above-the-fold image');
        } else {
          level = LEVELS.LOW;
          reasons.push('In-flow image (default)');
        }
        break;
      case 'xhr':
        level = LEVELS.HIGH;
        reasons.push('XHR / fetch');
        break;
      case 'beacon':
        level = LEVELS.LOWEST;
        reasons.push('Beacon / ping');
        break;
      case 'media':
        level = LEVELS.LOW;
        reasons.push('Audio / video');
        break;
      default:
        level = LEVELS.MEDIUM;
        reasons.push('Default');
    }

    // 3) Priority Hints nudge the estimate up/down one step.
    if (fp === 'high') {
      level = bump(level, 1);
      reasons.push('fetchpriority="high"');
    } else if (fp === 'low') {
      level = bump(level, -1);
      reasons.push('fetchpriority="low"');
    }

    return { level, reasons, estimated: true };
  }

  WFI.priority = { compute, LEVELS, BY_RANK, kindOf, fromReported };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WFI.priority;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
