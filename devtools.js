/*
 * devtools.js — registers the "Waterfall" DevTools panel.
 * Runs in the devtools_page context (has access to chrome.devtools.*).
 */
'use strict';

chrome.devtools.panels.create(
  'Waterfall',
  'icons/icon48.png',
  'panel.html',
  function (panel) {
    // Panel created. Nothing else required here — panel.js drives the UI.
    void panel;
  }
);
