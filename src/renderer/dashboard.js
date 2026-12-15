'use strict';
/* global api, UI_ICONS, svgIcon */
// The dashboard popup's header: which view, refresh, keep on top, open in the browser, close.

const $ = (id) => document.getElementById(id);
const ICONS = {
  home: 'M10,20V14H14V20H19V12H22L12,3L2,12H5V20H10Z',
  reload: 'M17.65,6.35C16.2,4.9 14.21,4 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20C15.73,20 18.84,17.45 19.73,14H17.65C16.83,16.33 14.61,18 12,18A6,6 0 0,1 6,12A6,6 0 0,1 12,6C13.66,6 15.14,6.69 16.22,7.78L13,11H20V4L17.65,6.35Z',
  pin: 'M16,12V4H17V2H7V4H8V12L6,14V16H11.2V22H12.8V16H18V14L16,12Z',
  open: 'M14,3V5H17.59L7.76,14.83L9.17,16.24L19,6.41V10H21V3M19,19H5V5H12V3H5C3.89,3 3,3.9 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V12H19V19Z',
  close: 'M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z',
};
$('logo').innerHTML = svgIcon(ICONS.home);
$('reload').innerHTML = svgIcon(ICONS.reload);
$('pin').innerHTML = svgIcon(ICONS.pin);
$('browser').innerHTML = svgIcon(ICONS.open);
$('close').innerHTML = svgIcon(ICONS.close);

let onTop = true;
api.on('dash:state', (s) => {
  if (s.accent) document.documentElement.style.setProperty('--accent', s.accent);
  onTop = !!s.onTop;
  $('pin').classList.toggle('on', onTop);
  $('pin').title = onTop ? 'Kept on top – click to let other windows cover it' : 'Keep on top';
  const pick = $('viewPick');
  const views = s.views || [];
  pick.classList.toggle('hidden', views.length < 2);
  $('dashTitle').textContent = views.length < 2 ? (views[0] ? views[0].title : 'Dashboard') : 'View';
  pick.innerHTML = views.map((v) => `<option value="${escapeHtml(v.path)}">${escapeHtml(v.title)}</option>`).join('');
  const cur = views.find((v) => v.path === s.view) || views[0];
  if (cur) pick.value = cur.path;
  $('err').classList.add('hidden');
});
api.on('dash:error', (m) => { $('err').textContent = m; $('err').classList.remove('hidden'); });
api.on('dash:loading', (on) => $('busy').classList.toggle('hidden', !on));

$('viewPick').onchange = (e) => api.send('dash:goView', e.target.value);
$('reload').onclick = () => api.send('dash:reload');
$('pin').onclick = () => api.send('dash:onTop', !onTop);
$('browser').onclick = () => api.send('dash:openBrowser');
$('close').onclick = () => api.send('dash:close');
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.send('dash:close'); });

function escapeHtml(t) {
  return String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
