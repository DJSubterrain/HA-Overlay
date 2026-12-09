'use strict';
/* global api */
const $ = (id) => document.getElementById(id);

api.on('position:info', (i) => {
  if (!i) return;
  document.documentElement.style.setProperty('--accent', i.accent || '#4fc3f7');
  $('title').textContent = i.title;
  $('hint').textContent = i.hint;
  $('size').textContent = i.sizeText;
  $('lock').textContent = i.locked ? ' (shape locked)' : '';
  $('note').textContent = i.controlsNote || '';
});

document.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => api.send('position:snap', b.dataset.c)));
$('save').onclick = () => api.send('position:done', true);
$('cancel').onclick = () => api.send('position:done', false);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') api.send('position:done', true);
  if (e.key === 'Escape') api.send('position:done', false);
});
