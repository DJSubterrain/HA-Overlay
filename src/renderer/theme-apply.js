'use strict';
/* global api */
// Colours from the Home Assistant theme (Settings › Appearance › Match my Home Assistant theme).
// Set on <body>, so they win over the accent each window sets on <html>.
(function () {
  const KEYS = ['--accent', '--bg', '--panel', '--panel-2', '--text', '--muted', '--line', '--line-2', '--radius'];
  function apply(vars) {
    const b = document.body;
    if (!b) return;
    for (const k of KEYS) b.style.removeProperty(k);
    if (vars) for (const k of KEYS) if (vars[k]) b.style.setProperty(k, vars[k]);
    b.classList.toggle('ha-themed', !!vars);
  }
  if (!window.api) return;
  api.on('theme:apply', apply);
  api.invoke('theme:get').then(apply).catch(() => {});
})();
