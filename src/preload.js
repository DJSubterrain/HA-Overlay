'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const ON = new Set([
  'overlay:show', 'overlay:hide', 'overlay:countdown', 'overlay:controls', 'overlay:camH',
  'webrtc:event', 'overlay:chime', 'settings:status', 'settings:goto', 'position:info', 'update:state',
  'timer:render', 'timer:alert', 'timer:stopAlert', 'settings:timerPlacement',
  'media:render', 'media:art', 'settings:mediaPlacement', 'settings:controlsPlacement', 'history:changed', 'theme:apply', 'settings:themeNote', 'overlay:accent', 'settings:placementMoved', 'dash:state', 'dash:error', 'dash:loading', 'settings:dnd', 'settings:dndState',
]);
const SEND = new Set([
  'webrtc:offer', 'webrtc:candidate', 'overlay:close', 'overlay:hover', 'overlay:videoSize', 'overlay:interactive', 'overlay:switchCamera',
  'settings:test', 'settings:identify', 'settings:pauseHotkey', 'settings:resumeHotkey',
  'app:openExternal', 'position:snap', 'position:done', 'update:install',
  'timer:size', 'timer:interactive', 'timer:action', 'timers:preview',
  'timer:dragStart', 'timer:drag', 'timer:dragEnd',
  'media:size', 'media:close', 'media:select', 'media:action', 'media:dragStart', 'media:drag', 'media:dragEnd',
  'settings:mediaTest', 'settings:mediaLook', 'controls:dragStart', 'controls:drag', 'controls:dragEnd', 'overlay:dragStart', 'overlay:drag', 'overlay:dragEnd', 'dash:goView', 'dash:reload', 'dash:close', 'dash:openBrowser', 'dash:onTop', 'settings:dashTest', 'history:seen',
]);
const INVOKE = new Set([
  'webrtc:getConfig', 'camera:snapshot', 'control:action', 'settings:get', 'settings:entities',
  'settings:save', 'settings:position', 'settings:tryHotkey', 'settings:iconFor', 'update:check', 'chime:list', 'chime:data', 'chime:add',
  'timers:sources', 'settings:timerPosition', 'media:addWallpaper', 'media:wallpaperData',
  'dash:list', 'dash:views', 'media:libraryAvailable', 'media:library', 'media:libraryImage', 'media:playItem',
  'settings:detectRemote', 'settings:export', 'settings:import', 'theme:get', 'theme:list',
  'alerts:test', 'alerts:phones', 'settings:dndState', 'alerts:computerName', 'history:list', 'history:image', 'history:remove', 'history:clear',
]);

contextBridge.exposeInMainWorld('api', {
  on(channel, cb) {
    if (ON.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
  send(channel, data) {
    if (SEND.has(channel)) ipcRenderer.send(channel, data);
  },
  invoke(channel, data) {
    if (!INVOKE.has(channel)) return Promise.reject(new Error('blocked'));
    return ipcRenderer.invoke(channel, data);
  },
});
