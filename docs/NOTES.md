# Developer notes

## Architecture at a glance

```
manifest.json
├── action → popup.html / popup.js / popup.css     (toolbar UI, quick stats)
├── devtools_page → devtools.html / devtools.js     (registers the panel)
│        └── panel.html / panel.js / panel.css       (full waterfall from HAR)
├── background.js (service worker)                   (on-demand overlay injection)
└── content/overlay.js + overlay.css                 (in-page Shadow-DOM overlay)

lib/  shared, dependency-free plain scripts (attach to globalThis.WFI)
├── format.js      bytes / ms / URL helpers
├── priority.js    the estimated-priority heuristic (documented)
└── waterfall.js   Resource-Timing + HAR normalisation, phase segments, stats
```

## Data sources per surface

| Surface        | Source                                             | Real priority? |
| -------------- | -------------------------------------------------- | -------------- |
| DevTools panel | `chrome.devtools.network` HAR entries              | Yes, when the HAR carries `_priority`; else estimated |
| In-page overlay | `performance.getEntriesByType('resource')` + `PerformanceObserver` + DOM | Estimated only |

## Messaging

`popup.js` → `background.js` (`WFI_TOGGLE_OVERLAY`, `WFI_OVERLAY_STATE`).
The background worker injects `lib/format.js`, `lib/priority.js` and
`content/overlay.js` with `chrome.scripting`, then reads
`window.__wfiOverlayVisible` back out to report state. Re-injection is
idempotent: `content/overlay.js` toggles an existing overlay instead of stacking.

## Icons

`icons/generate-icons.js` writes valid 16/48/128 PNGs using only Node's built-in
`zlib` (no dependencies). `icons/icon.svg` is the vector source. Regenerate with
`node icons/generate-icons.js`.
