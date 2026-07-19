/*
 * content/overlay.js — the injectable in-page overlay.
 *
 * Injected on demand by the background worker together with lib/format.js and
 * lib/priority.js (which populate globalThis.WFI). It reads the page's own
 * Resource Timing data + a PerformanceObserver, enriches each request by
 * matching it to its DOM element (to learn fetchpriority / loading=lazy /
 * render-blocking status), estimates a fetch priority, and renders a compact,
 * draggable, shadow-DOM panel. Nothing leaves the page.
 *
 * Re-running this file is idempotent: it toggles an existing overlay.
 */
'use strict';

(function () {
  const WFI = globalThis.WFI || {};
  const fmt = WFI.format;
  const prio = WFI.priority;
  const wf = WFI.waterfall;

  // waterfall.js may not be injected in the overlay bundle; provide the small
  // subset we need inline as a fallback so the overlay is self-sufficient.
  const PHASES = (wf && wf.PHASES) || [
    { key: 'blocked', label: 'Blocked', color: '#c9c2a6' },
    { key: 'dns', label: 'DNS', color: '#7c9082' },
    { key: 'connect', label: 'Connect', color: '#b8860b' },
    { key: 'tls', label: 'TLS', color: '#9c6b3f' },
    { key: 'ttfb', label: 'TTFB', color: '#6b8e23' },
    { key: 'download', label: 'Download', color: '#556b2f' },
  ];

  function span(a, b) {
    return a > 0 && b > 0 && b >= a ? b - a : 0;
  }

  function normalizeResource(e) {
    if (wf && wf.normalizeResource) return wf.normalizeResource(e);
    const start = e.startTime || 0;
    const duration = e.duration || 0;
    const detailed = e.responseStart > 0 && e.requestStart > 0;
    let phases;
    if (detailed) {
      const tls = e.secureConnectionStart > 0 ? span(e.secureConnectionStart, e.connectEnd) : 0;
      const firstNet = [e.domainLookupStart, e.connectStart, e.requestStart].filter((v) => v > 0)[0];
      phases = {
        blocked: firstNet ? Math.max(0, firstNet - start) : 0,
        dns: span(e.domainLookupStart, e.domainLookupEnd),
        connect: Math.max(0, span(e.connectStart, e.connectEnd) - tls),
        tls,
        ttfb: span(e.requestStart, e.responseStart),
        download: span(e.responseStart, e.responseEnd),
      };
    } else {
      phases = { blocked: 0, dns: 0, connect: 0, tls: 0, ttfb: 0, download: duration };
    }
    return {
      url: e.name,
      name: fmt.shortName(e.name),
      start,
      end: e.responseEnd || start + duration,
      duration,
      phases,
      transferSize: e.transferSize || 0,
      initiatorType: e.initiatorType || '',
    };
  }

  function phaseSegments(norm) {
    if (wf && wf.phaseSegments) return wf.phaseSegments(norm);
    const out = [];
    for (const p of PHASES) {
      const v = norm.phases[p.key] || 0;
      if (v > 0) out.push({ label: p.label, color: p.color, ms: v });
    }
    if (!out.length && norm.duration > 0)
      out.push({ label: 'Download', color: '#556b2f', ms: norm.duration });
    return out;
  }

  function matchMediaSafe(m) {
    try {
      return !m || m === 'all' || window.matchMedia(m).matches;
    } catch (e) {
      return true;
    }
  }

  // ---- DOM index: map resource URLs → element metadata --------------------
  function buildElementIndex() {
    const idx = new Map();
    const put = (url, data) => {
      if (!url) return;
      idx.set(url, Object.assign(idx.get(url) || {}, data));
    };

    document.querySelectorAll('img').forEach((img) => {
      const url = img.currentSrc || img.src;
      const r = img.getBoundingClientRect();
      const inView =
        r.width > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
      put(url, {
        lazy: img.loading === 'lazy',
        fetchPriority: img.getAttribute('fetchpriority') || '',
        aboveFold: inView,
        area: r.width * r.height,
      });
    });

    document.querySelectorAll('link[rel~="stylesheet"]').forEach((l) => {
      const inHead = !!l.closest('head');
      put(l.href, {
        renderBlocking: inHead && !l.disabled && matchMediaSafe(l.media),
        fetchPriority: l.getAttribute('fetchpriority') || '',
      });
    });

    document.querySelectorAll('link[rel~="preload"], link[rel~="modulepreload"]').forEach((l) => {
      put(l.href, {
        as: l.getAttribute('as') || (l.rel.includes('module') ? 'script' : ''),
        fetchPriority: l.getAttribute('fetchpriority') || '',
        rel: 'preload',
      });
    });

    document.querySelectorAll('script[src]').forEach((s) => {
      const inHead = !!s.closest('head');
      const asyncDefer = s.async || s.defer || s.type === 'module';
      put(s.src, {
        asyncDefer,
        renderBlocking: inHead && !s.async && !s.defer && s.type !== 'module',
        fetchPriority: s.getAttribute('fetchpriority') || '',
      });
    });

    return idx;
  }

  // ---- overlay factory -----------------------------------------------------
  function createOverlay() {
    const host = document.createElement('div');
    host.id = 'wfi-overlay-host';
    // Keep the host itself out of the layout/paint of the page as much as
    // possible; all real styling lives inside the shadow root.
    host.style.cssText =
      'all: initial; position: fixed; z-index: 2147483647; top: 16px; right: 16px;';
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    // Minimal fallback so the panel is usable before the async CSS loads.
    style.textContent = ':host{contain:layout style;} .wfi{font:12px sans-serif;}';
    shadow.appendChild(style);
    // Load the real, scoped stylesheet (declared web_accessible_resource).
    try {
      fetch(chrome.runtime.getURL('content/overlay.css'))
        .then((r) => r.text())
        .then((css) => {
          style.textContent = css;
        })
        .catch(() => {});
    } catch (e) {
      /* not in an extension context — keep fallback */
    }

    const root = document.createElement('div');
    root.className = 'wfi';
    root.innerHTML = `
      <div class="wfi-head" part="head">
        <span class="wfi-logo" aria-hidden="true"></span>
        <span class="wfi-title">Waterfall Inspector</span>
        <span class="wfi-est" title="Priorities are estimated from page-visible signals">est.</span>
        <span class="wfi-spacer"></span>
        <button class="wfi-btn wfi-collapse" type="button" title="Collapse" aria-label="Collapse">–</button>
        <button class="wfi-btn wfi-close" type="button" title="Close" aria-label="Close overlay">×</button>
      </div>
      <div class="wfi-body">
        <div class="wfi-chips" role="group" aria-label="Summary"></div>
        <div class="wfi-findings"></div>
        <div class="wfi-list" role="list" aria-label="Requests"></div>
        <div class="wfi-foot">
          Estimated priority · <a href="https://www.network-priority.com/core-browser-loading-mechanics-priority-queues/understanding-browser-resource-priority-queues/" target="_blank" rel="noopener noreferrer">how it works</a>
        </div>
      </div>`;
    shadow.appendChild(root);
    (document.documentElement || document.body).appendChild(host);

    const bodyEl = root.querySelector('.wfi-body');
    const chipsEl = root.querySelector('.wfi-chips');
    const findingsEl = root.querySelector('.wfi-findings');
    const listEl = root.querySelector('.wfi-list');
    const headEl = root.querySelector('.wfi-head');

    // ---- state ----
    const seen = new Map(); // key → PerformanceEntry
    let lcpUrl = '';
    let visible = true;
    let renderQueued = false;

    function keyOf(e) {
      return e.name + '|' + Math.round(e.startTime);
    }

    function ingest(list) {
      for (const e of list) {
        if (e.entryType === 'resource' || e.entryType === 'navigation') seen.set(keyOf(e), e);
      }
      queueRender();
    }

    function queueRender() {
      if (renderQueued) return;
      renderQueued = true;
      requestAnimationFrame(() => {
        renderQueued = false;
        if (visible) render();
      });
    }

    // ---- observers ----
    let ro, lcpo;
    try {
      ro = new PerformanceObserver((l) => ingest(l.getEntries()));
      ro.observe({ type: 'resource', buffered: true });
    } catch (e) {
      /* older engines */
    }
    try {
      lcpo = new PerformanceObserver((l) => {
        const es = l.getEntries();
        const last = es[es.length - 1];
        if (last && last.url) {
          lcpUrl = last.url;
          queueRender();
        }
      });
      lcpo.observe({ type: 'largest-contentful-paint', buffered: true });
    } catch (e) {
      /* LCP not supported */
    }
    // Seed existing entries.
    ingest(performance.getEntriesByType('resource'));

    // ---- analysis ----
    function analyzed() {
      const idx = buildElementIndex();
      const pageOrigin = location.origin;
      const norms = [];
      for (const e of seen.values()) {
        const n = normalizeResource(e);
        const meta = idx.get(n.url) || {};
        const kind = prio.kindOf({ initiatorType: n.initiatorType, url: n.url });
        n.kind = kind;
        n.isRenderBlocking = !!meta.renderBlocking;
        n.lcpCandidate = !!lcpUrl && n.url === lcpUrl;
        n.lazyAboveFold = !!meta.lazy && !!meta.aboveFold;
        const p = prio.compute({
          initiatorType: n.initiatorType,
          url: n.url,
          as: meta.as,
          rel: meta.rel,
          fetchPriority: meta.fetchPriority,
          renderBlocking: n.isRenderBlocking,
          asyncDefer: meta.asyncDefer,
          lazy: meta.lazy,
          lcpCandidate: n.lcpCandidate,
        });
        n.priority = p.level;
        n.priorityReasons = p.reasons;
        n.thirdParty = fmt.isThirdParty(n.url, pageOrigin);
        norms.push(n);
      }

      let min = Infinity;
      let max = 0;
      for (const n of norms) {
        if (n.start < min) min = n.start;
        if (n.end > max) max = n.end;
      }
      if (!isFinite(min)) min = 0;
      const span2 = Math.max(1, max - min);
      const lateThreshold = Math.max(500, span2 * 0.25);
      for (const n of norms) {
        const critical =
          n.kind === 'css' || n.kind === 'font' || (n.kind === 'image' && n.transferSize > 40000);
        n.isLate = critical && n.start - min > lateThreshold;
      }
      return { norms, min, span: span2, pageOrigin };
    }

    // ---- render ----
    function chip(k, v) {
      const c = document.createElement('div');
      c.className = 'wfi-chip';
      c.innerHTML = `<span class="k"></span><span class="v"></span>`;
      c.querySelector('.k').textContent = k;
      c.querySelector('.v').textContent = v;
      return c;
    }

    function render() {
      const { norms, min, span: sp, pageOrigin } = analyzed();
      norms.sort((a, b) => a.start - b.start);

      // chips
      let bytes = 0;
      const origins = new Set();
      let blocking = 0;
      let late = 0;
      let lazyFold = 0;
      for (const n of norms) {
        bytes += n.transferSize || 0;
        if (n.thirdParty) origins.add(fmt.origin(n.url));
        if (n.isRenderBlocking) blocking++;
        if (n.isLate) late++;
        if (n.lazyAboveFold) lazyFold++;
      }
      chipsEl.textContent = '';
      chipsEl.appendChild(chip('Requests', String(norms.length)));
      chipsEl.appendChild(chip('Transferred', fmt.bytes(bytes)));
      chipsEl.appendChild(chip('Blocking', String(blocking)));
      chipsEl.appendChild(chip('3rd-party', String(origins.size)));

      // findings
      findingsEl.textContent = '';
      if (blocking) addFinding('bad', blocking + ' render-blocking resource(s) in <head>');
      if (late) addFinding('warn', late + ' late-discovered critical asset(s) — consider preload');
      if (lazyFold) addFinding('warn', lazyFold + ' lazy image(s) above the fold / LCP-risky');
      if (!blocking && !late && !lazyFold) addFinding('ok', 'No blocking / late-critical issues found');

      // list
      listEl.textContent = '';
      for (const n of norms) {
        listEl.appendChild(rowFor(n, min, sp));
      }
      void pageOrigin;
    }

    function addFinding(kind, text) {
      const d = document.createElement('div');
      d.className = 'wfi-finding ' + kind;
      d.textContent = text;
      findingsEl.appendChild(d);
    }

    function rowFor(n, min, sp) {
      const row = document.createElement('div');
      row.className =
        'wfi-row' + (n.isRenderBlocking ? ' block' : '') + (n.isLate ? ' late' : '');
      row.setAttribute('role', 'listitem');

      const label = document.createElement('div');
      label.className = 'wfi-name';
      label.textContent = n.name;
      label.title = n.url + '\n' + n.priorityReasons.join('; ');

      const badge = document.createElement('span');
      badge.className = 'wfi-badge';
      badge.style.background = n.priority.color;
      badge.textContent = n.priority.label;
      badge.title = 'Estimated: ' + n.priorityReasons.join('; ');

      const bar = document.createElement('div');
      bar.className = 'wfi-bar';
      const leftPct = ((n.start - min) / sp) * 100;
      let cursor = leftPct;
      for (const s of phaseSegments(n)) {
        const w = (s.ms / sp) * 100;
        const seg = document.createElement('span');
        seg.className = 'seg';
        seg.style.left = cursor + '%';
        seg.style.width = Math.max(0.5, w) + '%';
        seg.style.background = s.color;
        seg.title = s.label + ': ' + fmt.ms(s.ms);
        bar.appendChild(seg);
        cursor += w;
      }

      const size = document.createElement('div');
      size.className = 'wfi-size';
      size.textContent = fmt.bytes(n.transferSize);

      const meta = document.createElement('div');
      meta.className = 'wfi-meta';
      meta.appendChild(badge);
      meta.appendChild(size);

      row.appendChild(label);
      row.appendChild(meta);
      row.appendChild(bar);
      return row;
    }

    // ---- interactions: drag / collapse / close ----
    let dragging = false;
    let sx = 0;
    let sy = 0;
    let ox = 0;
    let oy = 0;
    headEl.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('.wfi-btn')) return;
      dragging = true;
      const rect = host.getBoundingClientRect();
      // Switch to left/top positioning for dragging.
      host.style.right = 'auto';
      host.style.left = rect.left + 'px';
      host.style.top = rect.top + 'px';
      sx = ev.clientX;
      sy = ev.clientY;
      ox = rect.left;
      oy = rect.top;
      headEl.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    headEl.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const nx = Math.max(0, Math.min(innerWidth - 40, ox + (ev.clientX - sx)));
      const ny = Math.max(0, Math.min(innerHeight - 20, oy + (ev.clientY - sy)));
      host.style.left = nx + 'px';
      host.style.top = ny + 'px';
    });
    const endDrag = (ev) => {
      if (dragging && ev.pointerId != null) {
        try {
          headEl.releasePointerCapture(ev.pointerId);
        } catch (e) {
          /* ignore */
        }
      }
      dragging = false;
    };
    headEl.addEventListener('pointerup', endDrag);
    headEl.addEventListener('pointercancel', endDrag);

    root.querySelector('.wfi-collapse').addEventListener('click', () => {
      const collapsed = root.classList.toggle('collapsed');
      bodyEl.hidden = collapsed;
    });

    const api = {
      el: host,
      show() {
        visible = true;
        host.style.display = '';
        window.__wfiOverlayVisible = true;
        render();
      },
      hide() {
        visible = false;
        host.style.display = 'none';
        window.__wfiOverlayVisible = false;
      },
      toggle() {
        if (host.style.display === 'none') this.show();
        else this.hide();
      },
      destroy() {
        try {
          ro && ro.disconnect();
          lcpo && lcpo.disconnect();
        } catch (e) {
          /* ignore */
        }
        host.remove();
        window.__wfiOverlay = null;
        window.__wfiOverlayVisible = false;
      },
    };

    root.querySelector('.wfi-close').addEventListener('click', () => api.destroy());

    window.__wfiOverlayVisible = true;
    render();
    return api;
  }

  // ---- idempotent entrypoint ----------------------------------------------
  if (window.__wfiOverlay && window.__wfiOverlay.el && document.contains(window.__wfiOverlay.el)) {
    window.__wfiOverlay.toggle();
  } else {
    if (!prio || !fmt) {
      // Libraries didn't load; nothing to render.
      console.warn('[Waterfall Inspector] shared libs missing; overlay not started.');
    } else {
      window.__wfiOverlay = createOverlay();
    }
  }
})();
