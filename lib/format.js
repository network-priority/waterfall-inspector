/*
 * format.js — small, dependency-free formatting helpers.
 *
 * Works both as a plain <script> (attaches to globalThis.WFI.format) and as a
 * CommonJS module (for quick node-based unit checks). No build step required.
 */
(function (root) {
  'use strict';

  const WFI = (root.WFI = root.WFI || {});

  /**
   * Human-readable byte size. Accepts undefined/null/0 gracefully.
   * @param {number} n bytes
   * @returns {string}
   */
  function bytes(n) {
    if (n == null || isNaN(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    // 1 decimal for KB+, none for raw bytes.
    return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + units[i];
  }

  /**
   * Human-readable duration in milliseconds.
   * @param {number} ms
   * @returns {string}
   */
  function ms(ms) {
    if (ms == null || isNaN(ms) || ms < 0) return '0 ms';
    if (ms < 1) return ms.toFixed(2) + ' ms';
    if (ms < 1000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }

  /**
   * Extract a short, display-friendly name from a URL (filename or last path
   * segment, falling back to the origin for "/" style paths).
   * @param {string} url
   * @returns {string}
   */
  function shortName(url) {
    if (!url) return '(unknown)';
    if (url.startsWith('data:')) {
      const mime = url.slice(5, url.indexOf(';') > -1 ? url.indexOf(';') : url.indexOf(','));
      return 'data: ' + (mime || 'inline');
    }
    try {
      const u = new URL(url);
      const parts = u.pathname.split('/').filter(Boolean);
      let name = parts.length ? parts[parts.length - 1] : u.hostname;
      if (u.search) name += u.search.length > 12 ? '?…' : u.search;
      return decodeURIComponent(name) || u.hostname;
    } catch (e) {
      return url.length > 60 ? url.slice(0, 57) + '…' : url;
    }
  }

  /**
   * Origin (scheme + host) of a URL, or '' when it cannot be parsed.
   * @param {string} url
   * @returns {string}
   */
  function origin(url) {
    try {
      return new URL(url).origin;
    } catch (e) {
      return '';
    }
  }

  /**
   * Hostname of a URL, or '' when it cannot be parsed.
   * @param {string} url
   * @returns {string}
   */
  function host(url) {
    try {
      return new URL(url).hostname;
    } catch (e) {
      return '';
    }
  }

  /**
   * True when `url` belongs to a different origin than `pageOrigin`.
   * @param {string} url
   * @param {string} pageOrigin
   * @returns {boolean}
   */
  function isThirdParty(url, pageOrigin) {
    const o = origin(url);
    if (!o || !pageOrigin) return false;
    return o !== pageOrigin;
  }

  /**
   * Lower-case file extension (without the dot) inferred from a URL path.
   * @param {string} url
   * @returns {string}
   */
  function ext(url) {
    try {
      const p = new URL(url).pathname;
      const m = /\.([a-z0-9]+)$/i.exec(p);
      return m ? m[1].toLowerCase() : '';
    } catch (e) {
      const m = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(url || '');
      return m ? m[1].toLowerCase() : '';
    }
  }

  WFI.format = { bytes, ms, shortName, origin, host, isThirdParty, ext };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WFI.format;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
