/*
 * panel.js — DevTools "Waterfall" panel controller.
 *
 * Data source: chrome.devtools.network. Each finished request yields a HAR
 * entry (getContent/getHAR); we normalise it, attach an estimated priority
 * (preferring the browser-reported HAR `_priority` when present), run the
 * render-blocking / late-discovery analysis, and render a sortable waterfall.
 */
'use strict';

(function () {
  const fmt = WFI.format;
  const prio = WFI.priority;
  const wf = WFI.waterfall;

  /** @type {object[]} normalized + annotated entries */
  let entries = [];
  let pageStartMs = null;
  let pageOrigin = '';

  const els = {
    rows: document.getElementById('rows'),
    empty: document.getElementById('empty'),
    summary: document.getElementById('summary'),
    findings: document.getElementById('findings'),
    legend: document.getElementById('legend'),
    filter: document.getElementById('filter'),
    typeFilter: document.getElementById('type-filter'),
    sort: document.getElementById('sort'),
    copy: document.getElementById('copy-report'),
    clear: document.getElementById('clear'),
  };

  const DISPLAY_TYPE = {
    document: 'Doc',
    css: 'CSS',
    script: 'JS',
    image: 'Img',
    font: 'Font',
    xhr: 'XHR',
    beacon: 'Beacon',
    media: 'Media',
    other: 'Other',
  };

  // --- ingest ---------------------------------------------------------------

  function annotate(norm) {
    const kind = prio.kindOf({
      resourceType: norm.resourceType,
      initiatorType: norm.initiatorType,
      url: norm.url,
    });
    norm.kind = kind;

    // Render-blocking heuristic for HAR data: parser-initiated CSS/JS early in
    // the page. (async/defer isn't exposed in HAR, so this is an estimate.)
    const parserInitiated = /parser/i.test(norm.initiatorType || '');
    norm.isRenderBlocking = parserInitiated && (kind === 'css' || kind === 'script');

    const p = prio.compute({
      resourceType: norm.resourceType,
      initiatorType: norm.initiatorType,
      url: norm.url,
      reportedPriority: norm.reportedPriority,
      renderBlocking: norm.isRenderBlocking,
    });
    norm.priority = p.level;
    norm.priorityReasons = p.reasons;
    norm.priorityEstimated = p.estimated;
    return norm;
  }

  function markLateDiscovered(list) {
    const tl = wf.timeline(list);
    // "late" = discovered well after the page started, yet looks critical.
    const threshold = Math.max(500, tl.span * 0.25);
    for (const n of list) {
      const critical = n.kind === 'css' || n.kind === 'font' || (n.kind === 'image' && n.transferSize > 40000);
      n.isLate = critical && n.start - tl.min > threshold;
    }
  }

  // Retain raw HAR entries and renormalize against the earliest page start so
  // all bars share one timeline even as earlier requests arrive out of order.
  let rawEntries = [];
  function ingest(harEntry) {
    rawEntries.push(harEntry);
    const startMs = Date.parse(harEntry.startedDateTime);
    if (!isNaN(startMs)) pageStartMs = pageStartMs == null ? startMs : Math.min(pageStartMs, startMs);
    rebuild();
  }

  function rebuild() {
    entries = rawEntries.map((h) => annotate(wf.normalizeHar(h, pageStartMs || 0)));
    if (!pageOrigin) {
      const doc = entries.find((e) => e.kind === 'document');
      if (doc) pageOrigin = fmt.origin(doc.url);
    }
    markLateDiscovered(entries);
    render();
  }

  // --- rendering ------------------------------------------------------------

  function currentView() {
    const q = (els.filter.value || '').trim().toLowerCase();
    const type = els.typeFilter.value;
    const typeKind = type === 'stylesheet' ? 'css' : type;
    let view = entries.filter((e) => {
      if (q && !e.url.toLowerCase().includes(q)) return false;
      if (typeKind) {
        if (typeKind === 'other') {
          if (['document', 'css', 'script', 'image', 'font', 'xhr'].includes(e.kind)) return false;
        } else if (e.kind !== typeKind) {
          return false;
        }
      }
      return true;
    });

    const sort = els.sort.value;
    view = view.slice().sort((a, b) => {
      switch (sort) {
        case 'priority':
          return b.priority.rank - a.priority.rank || a.start - b.start;
        case 'size':
          return (b.transferSize || 0) - (a.transferSize || 0);
        case 'duration':
          return (b.duration || 0) - (a.duration || 0);
        default:
          return a.start - b.start;
      }
    });
    return view;
  }

  function badge(norm) {
    const lvl = norm.priority;
    const b = document.createElement('span');
    b.className = 'badge' + (norm.priorityEstimated ? ' est' : '');
    b.style.background = lvl.color;
    b.title =
      (norm.priorityEstimated ? 'Estimated priority — ' : 'Browser-reported priority — ') +
      norm.priorityReasons.join('; ');
    const dot = document.createElement('span');
    dot.className = 'dot';
    b.appendChild(dot);
    b.appendChild(document.createTextNode(lvl.label));
    return b;
  }

  function barCell(norm, tl) {
    const cell = document.createElement('div');
    cell.className = 'bar';
    const segs = wf.phaseSegments(norm);
    const leftPct = ((norm.start - tl.min) / tl.span) * 100;
    let cursor = leftPct;
    for (const s of segs) {
      const w = (s.ms / tl.span) * 100;
      const seg = document.createElement('span');
      seg.className = 'seg';
      seg.style.left = cursor + '%';
      seg.style.width = Math.max(0.4, w) + '%';
      seg.style.background = s.color;
      seg.title = s.label + ': ' + fmt.ms(s.ms);
      cell.appendChild(seg);
      cursor += w;
    }
    cell.setAttribute(
      'aria-label',
      'Starts at ' + fmt.ms(norm.start - tl.min) + ', total ' + fmt.ms(norm.duration)
    );
    return cell;
  }

  function render() {
    const view = currentView();
    els.empty.classList.toggle('hidden', entries.length > 0);
    els.rows.textContent = '';

    const tl = wf.timeline(entries.length ? entries : view);

    for (const n of view) {
      const tr = document.createElement('tr');
      tr.className = 'row' + (n.isRenderBlocking ? ' blocking' : '') + (n.isLate ? ' late' : '');
      tr.tabIndex = 0;

      // name
      const nameTd = document.createElement('td');
      nameTd.className = 'col-name';
      const nameCell = document.createElement('div');
      nameCell.className = 'name-cell';
      const fname = document.createElement('span');
      fname.className = 'fname';
      fname.textContent = n.name;
      fname.title = n.url;
      nameCell.appendChild(fname);
      if (n.isRenderBlocking) nameCell.appendChild(flag('block', 'blocking'));
      if (n.isLate) nameCell.appendChild(flag('late', 'late'));
      nameTd.appendChild(nameCell);
      tr.appendChild(nameTd);

      // type
      const typeTd = document.createElement('td');
      typeTd.className = 'col-type';
      typeTd.textContent = DISPLAY_TYPE[n.kind] || n.kind;
      tr.appendChild(typeTd);

      // priority
      const prioTd = document.createElement('td');
      prioTd.className = 'col-prio';
      prioTd.appendChild(badge(n));
      tr.appendChild(prioTd);

      // size
      const sizeTd = document.createElement('td');
      sizeTd.className = 'col-size mono';
      sizeTd.textContent = fmt.bytes(n.transferSize);
      tr.appendChild(sizeTd);

      // time
      const timeTd = document.createElement('td');
      timeTd.className = 'col-time mono';
      timeTd.textContent = fmt.ms(n.duration);
      tr.appendChild(timeTd);

      // waterfall
      const wfTd = document.createElement('td');
      wfTd.className = 'col-wf';
      wfTd.appendChild(barCell(n, tl));
      tr.appendChild(wfTd);

      els.rows.appendChild(tr);
    }

    renderSummary();
    renderFindings();
    renderLegend();
  }

  function flag(cls, label) {
    const s = document.createElement('span');
    s.className = 'flag ' + cls;
    s.textContent = label;
    return s;
  }

  function stat(k, v, sub) {
    const d = document.createElement('div');
    d.className = 'stat';
    const kk = document.createElement('div');
    kk.className = 'k';
    kk.textContent = k;
    const vv = document.createElement('div');
    vv.className = 'v';
    vv.textContent = v;
    if (sub) {
      const s = document.createElement('small');
      s.textContent = ' ' + sub;
      vv.appendChild(s);
    }
    d.appendChild(kk);
    d.appendChild(vv);
    return d;
  }

  function renderSummary() {
    els.summary.textContent = '';
    if (!entries.length) return;
    const s = wf.computeStats(entries, pageOrigin);
    els.summary.appendChild(stat('Requests', String(s.totalRequests)));
    els.summary.appendChild(stat('Transferred', fmt.bytes(s.totalBytes)));
    els.summary.appendChild(stat('Render-blocking', String(s.renderBlocking)));
    els.summary.appendChild(stat('3rd-party origins', String(s.thirdPartyOrigins)));
    if (s.largest) els.summary.appendChild(stat('Largest', fmt.bytes(s.largest.transferSize), s.largest.name));
    if (s.slowest) els.summary.appendChild(stat('Slowest', fmt.ms(s.slowest.duration), s.slowest.name));
  }

  function renderFindings() {
    els.findings.textContent = '';
    if (!entries.length) return;

    const blocking = entries.filter((e) => e.isRenderBlocking);
    const late = entries.filter((e) => e.isLate);

    if (blocking.length) {
      els.findings.appendChild(
        finding(
          'bad',
          blocking.length + ' render-blocking resource(s)',
          'Parser-fetched CSS/JS in the document head delay first paint. Consider async/defer for scripts and inlining critical CSS.',
          blocking.slice(0, 6).map((e) => e.name)
        )
      );
    }
    if (late.length) {
      els.findings.appendChild(
        finding(
          'warn',
          late.length + ' late-discovered critical asset(s)',
          'These look critical (CSS/font/large image) but were fetched late. A <link rel="preload"> can move discovery earlier.',
          late.slice(0, 6).map((e) => e.name)
        )
      );
    }
    if (!blocking.length && !late.length) {
      els.findings.appendChild(
        finding('ok', 'No render-blocking or late-critical issues detected', 'Nice — the critical path looks lean.', [])
      );
    }
  }

  function finding(kind, title, body, items) {
    const d = document.createElement('div');
    d.className = 'finding ' + (kind === 'ok' ? '' : kind);
    const b = document.createElement('b');
    b.textContent = title;
    d.appendChild(b);
    d.appendChild(document.createTextNode(' — ' + body));
    if (items && items.length) {
      const ul = document.createElement('ul');
      for (const it of items) {
        const li = document.createElement('li');
        li.textContent = it;
        ul.appendChild(li);
      }
      d.appendChild(ul);
    }
    return d;
  }

  function renderLegend() {
    if (els.legend.childElementCount) return;
    for (const p of wf.PHASES) {
      const item = document.createElement('span');
      item.className = 'item';
      const sw = document.createElement('span');
      sw.className = 'sw';
      sw.style.background = p.color;
      item.appendChild(sw);
      item.appendChild(document.createTextNode(p.label));
      els.legend.appendChild(item);
    }
  }

  // --- copy report ----------------------------------------------------------

  function buildReport() {
    const s = wf.computeStats(entries, pageOrigin);
    const lines = [];
    lines.push('Waterfall Inspector report');
    lines.push('Origin: ' + (pageOrigin || 'n/a'));
    lines.push('Generated: ' + new Date().toISOString());
    lines.push('');
    lines.push('Summary');
    lines.push('  Requests: ' + s.totalRequests);
    lines.push('  Transferred: ' + fmt.bytes(s.totalBytes));
    lines.push('  Render-blocking: ' + s.renderBlocking);
    lines.push('  Third-party origins: ' + s.thirdPartyOrigins);
    if (s.largest) lines.push('  Largest: ' + s.largest.name + ' (' + fmt.bytes(s.largest.transferSize) + ')');
    if (s.slowest) lines.push('  Slowest: ' + s.slowest.name + ' (' + fmt.ms(s.slowest.duration) + ')');
    lines.push('');

    const blocking = entries.filter((e) => e.isRenderBlocking);
    const late = entries.filter((e) => e.isLate);
    if (blocking.length) {
      lines.push('Render-blocking resources:');
      blocking.forEach((e) => lines.push('  - ' + e.name + '  ' + e.url));
      lines.push('');
    }
    if (late.length) {
      lines.push('Late-discovered critical assets (consider preload):');
      late.forEach((e) => lines.push('  - ' + e.name + '  ' + e.url));
      lines.push('');
    }

    lines.push('Requests (priority is browser-reported where available, else estimated):');
    entries
      .slice()
      .sort((a, b) => a.start - b.start)
      .forEach((e) => {
        lines.push(
          '  [' +
            e.priority.label.padEnd(7) +
            (e.priorityEstimated ? '~' : ' ') +
            '] ' +
            (DISPLAY_TYPE[e.kind] || e.kind).padEnd(6) +
            fmt.bytes(e.transferSize).padStart(9) +
            '  ' +
            fmt.ms(e.duration).padStart(8) +
            '  ' +
            e.url
        );
      });
    lines.push('');
    lines.push('Priority marked with ~ is an estimate. Built alongside network-priority.com');
    return lines.join('\n');
  }

  async function copyReport() {
    const text = buildReport();
    try {
      await navigator.clipboard.writeText(text);
      flash(els.copy, 'Copied!');
    } catch (e) {
      // Clipboard API can be blocked in the devtools context; fall back.
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        flash(els.copy, 'Copied!');
      } catch (e2) {
        flash(els.copy, 'Copy failed');
      }
      ta.remove();
    }
  }

  function flash(btn, msg) {
    const old = btn.textContent;
    btn.textContent = msg;
    btn.disabled = true;
    setTimeout(() => {
      btn.textContent = old;
      btn.disabled = false;
    }, 1200);
  }

  // --- wiring ---------------------------------------------------------------

  function reset() {
    rawEntries = [];
    entries = [];
    pageStartMs = null;
    pageOrigin = '';
    els.legend.textContent = '';
    render();
  }

  function boot() {
    // Prefill from any already-captured HAR (e.g. panel opened mid-session).
    if (chrome.devtools.network.getHAR) {
      chrome.devtools.network.getHAR((har) => {
        if (har && har.entries) har.entries.forEach(ingest);
      });
    }

    chrome.devtools.network.onRequestFinished.addListener((req) => {
      ingest(req);
    });

    // Reset when the inspected page navigates.
    if (chrome.devtools.network.onNavigated) {
      chrome.devtools.network.onNavigated.addListener(() => reset());
    }

    els.filter.addEventListener('input', render);
    els.typeFilter.addEventListener('change', render);
    els.sort.addEventListener('change', render);
    els.copy.addEventListener('click', copyReport);
    els.clear.addEventListener('click', reset);

    render();
  }

  boot();
})();
