'use strict';
const q = new URLSearchParams(location.search);
const el = document.getElementById('n');
el.textContent = q.get('n') || '';
const accent = q.get('accent');
if (accent && /^#[0-9a-f]{6}$/i.test(accent)) el.style.borderColor = accent;
