/*
 * waterfall.js — normalises timing data (Resource Timing API + HAR) into a
 * common shape and provides rendering/analysis helpers shared by the DevTools
 * panel and the in-page overlay.
 */
(function (root) {
  'use strict';

  const WFI = (root.WFI = root.WFI || {});
  const fmt = WFI.format || {};

  // Ordered timing phases with display labels and colours (earthy palette).
  const PHASES = [
    { key: 'blocked', label: 'Blocked / stalled', color: '#c9c2a6' },
    { key: 'dns', label: 'DNS lookup', color: '#7c9082' },
    { key: 'connect', label: 'Initial connection', color: '#b8860b' },
    { key: 'tls', label: 'TLS / SSL', color: '#9c6b3f' },
    { key: 'ttfb', label: 'Waiting (TTFB)', color: '#6b8e23' },
    { key: 'download', label: 'Content download', color: '#556b2f' },
  ];
  const PHASE_MAP = PHASES.reduce((m, p) => ((m[p.key] = p), m), {});

  function span(a, b) {
    return a > 0 && b > 0 && b >= a ? b - a : 0;
  }

  /**
   * Normalise a PerformanceResourceTiming entry (or navigation entry).
   * Cross-origin resources without Timing-Allow-Origin expose only startTime,
   * duration and (sometimes) transferSize; we fall back to a single bar.
   *
   * @param {PerformanceEntry} e
   * @param {number} originTime performance timeOrigin baseline (usually 0 here)
   * @returns {object}
   */
  function normalizeResource(e, originTime) {
    const start = e.startTime || 0;
    const duration = e.duration || 0;
    const end = e.responseEnd || start + duration;

    let phases;
    const detailed = e.responseStart > 0 && e.requestStart > 0;
    if (detailed) {
      const dns = span(e.domainLookupStart, e.domainLookupEnd);
      const connectFull = span(e.connectStart, e.connectEnd);
      const tls = e.secureConnectionStart > 0 ? span(e.secureConnectionStart, e.connectEnd) : 0;
      const ttfb = span(e.requestStart, e.responseStart);
      const download = span(e.responseStart, e.responseEnd);
      const firstNet = [e.domainLookupStart, e.connectStart, e.requestStart].filter((v) => v > 0)[0];
      const blocked = firstNet ? Math.max(0, firstNet - start) : 0;
      phases = {
        blocked,
        dns,
        connect: Math.max(0, connectFull - tls),
        tls,
        ttfb,
        download,
      };
    } else {
      // Opaque timing — show the whole thing as one "download" bar.
      phases = { blocked: 0, dns: 0, connect: 0, tls: 0, ttfb: 0, download: duration };
    }

    return {
      url: e.name,
      name: fmt.shortName ? fmt.shortName(e.name) : e.name,
      start,
      end,
      duration,
      phases,
      transferSize: e.transferSize || 0,
      encodedBodySize: e.encodedBodySize || 0,
      decodedBodySize: e.decodedBodySize || 0,
      initiatorType: e.initiatorType || '',
      nextHopProtocol: e.nextHopProtocol || '',
      renderBlockingStatus: e.renderBlockingStatus || '',
      opaqueTiming: !detailed,
      source: 'resource-timing',
    };
  }

  /**
   * Normalise a HAR entry (chrome.devtools.network / getHAR).
   * @param {object} entry HAR entry
   * @param {number} pageStartMs epoch ms of the earliest request
   * @returns {object}
   */
  function normalizeHar(entry, pageStartMs) {
    const t = entry.timings || {};
    const clamp = (v) => (typeof v === 'number' && v > 0 ? v : 0);
    const req = entry.request || {};
    const res = entry.response || {};
    const startMs = Date.parse(entry.startedDateTime);
    const start = isNaN(startMs) ? 0 : startMs - pageStartMs;

    const ssl = clamp(t.ssl);
    const connect = clamp(t.connect);
    const phases = {
      blocked: clamp(t.blocked),
      dns: clamp(t.dns),
      connect: Math.max(0, connect - ssl),
      tls: ssl,
      ttfb: clamp(t.send) + clamp(t.wait),
      download: clamp(t.receive),
    };

    const transfer =
      (res._transferSize != null && res._transferSize >= 0 && res._transferSize) ||
      (res.bodySize != null && res.bodySize >= 0 && res.bodySize) ||
      (res.content && res.content.size) ||
      0;

    return {
      url: req.url || '',
      name: fmt.shortName ? fmt.shortName(req.url || '') : req.url || '',
      start,
      end: start + (entry.time || 0),
      duration: entry.time || 0,
      phases,
      transferSize: transfer,
      encodedBodySize: (res.content && res.content.size) || 0,
      decodedBodySize: (res.content && res.content.size) || 0,
      initiatorType: (entry._initiator && entry._initiator.type) || '',
      resourceType: entry._resourceType || '',
      reportedPriority: entry._priority || '',
      status: res.status || 0,
      mimeType: (res.content && res.content.mimeType) || '',
      nextHopProtocol: res.httpVersion || '',
      opaqueTiming: false,
      source: 'har',
    };
  }

  /**
   * Ordered, non-zero phase segments for a normalized entry.
   * @param {object} norm
   * @returns {Array<{key,label,color,ms}>}
   */
  function phaseSegments(norm) {
    const out = [];
    for (const p of PHASES) {
      const v = norm.phases[p.key] || 0;
      if (v > 0) out.push({ key: p.key, label: p.label, color: p.color, ms: v });
    }
    // Guarantee at least one visible segment when there is any duration.
    if (out.length === 0 && norm.duration > 0) {
      const p = PHASE_MAP.download;
      out.push({ key: p.key, label: p.label, color: p.color, ms: norm.duration });
    }
    return out;
  }

  /**
   * Build a timeline window for a set of normalized entries.
   * @param {object[]} norms
   * @returns {{min:number,max:number,span:number}}
   */
  function timeline(norms) {
    let min = Infinity;
    let max = 0;
    for (const n of norms) {
      if (n.start < min) min = n.start;
      if (n.end > max) max = n.end;
    }
    if (!isFinite(min)) min = 0;
    return { min, max, span: Math.max(1, max - min) };
  }

  /**
   * Aggregate summary statistics.
   * @param {object[]} norms
   * @param {string} pageOrigin
   * @returns {object}
   */
  function computeStats(norms, pageOrigin) {
    let totalBytes = 0;
    let renderBlocking = 0;
    const origins = new Set();
    let largest = null;
    let slowest = null;

    for (const n of norms) {
      totalBytes += n.transferSize || 0;
      if (n.isRenderBlocking) renderBlocking++;
      const o = fmt.origin ? fmt.origin(n.url) : '';
      if (o && o !== pageOrigin) origins.add(o);
      if (!largest || (n.transferSize || 0) > (largest.transferSize || 0)) largest = n;
      if (!slowest || (n.duration || 0) > (slowest.duration || 0)) slowest = n;
    }

    return {
      totalRequests: norms.length,
      totalBytes,
      renderBlocking,
      thirdPartyOrigins: origins.size,
      largest,
      slowest,
    };
  }

  WFI.waterfall = {
    PHASES,
    PHASE_MAP,
    normalizeResource,
    normalizeHar,
    phaseSegments,
    timeline,
    computeStats,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WFI.waterfall;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
