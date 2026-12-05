DOORBELL OVERLAY
================

A small Windows tray app that pops up a live picture-in-picture of your
video doorbell when someone presses it, then hides itself again. It
uses Home Assistant to know when the bell is pressed and to get the
video.

You need
--------
- Windows 10 or 11 (64-bit). Nothing else to install: .NET is built in,
  and WebView2 comes with Windows.
- Home Assistant, with your doorbell added. You need two entities from
  it: one that changes when the button is pressed (often
  "event.<name>_chime" or a "binary_sensor ... ding"/"doorbell" entity)
  and the doorbell's camera entity.
- A Home Assistant long-lived access token.

Setting it up
-------------
1. Put DoorbellOverlay.exe somewhere permanent (for example
   C:\Users\<you>\DoorbellOverlay\) and run it. Windows may say
   "Windows protected your PC" because the app isn't code-signed:
   click "More info", then "Run anyway".
2. The Settings window opens. Enter your Home Assistant address, for
   example http://homeassistant.local:8123 or http://192.168.1.x:8123.
   If you want it to work away from home, use your external https
   address (such as your Nabu Casa URL).
3. In Home Assistant, open your profile > Security > Long-lived access
   tokens, create a token, and paste it into "Access token".
   The token is stored encrypted for your Windows account only.
4. Click "Test connection". The two dropdowns then list your entities:
   pick the doorbell press entity and the camera.
5. Choose a monitor and click "Set position...". Drag the frame where
   you want the overlay, drag its edges to resize it, or use the arrow
   buttons to snap to a corner. Press Enter to save.
   "Identify monitors" shows a number on each screen.
6. Click "Test overlay" to check it, tick "Start with Windows" if you
   want it to run at login, and click Save.

Using it
--------
- It sits in the system tray. Right-click the icon for "Show front door
  now", "Set position...", "Settings..." and "Exit". Double-click the
  icon to view the camera at any time.
- When the bell rings, the overlay appears on top of your windows
  without taking focus. A bar along the bottom counts down; it pauses
  while your mouse is over the overlay. The X closes it and the
  speaker button turns the doorbell's sound on or off.
- After the first live view, the app remembers the camera's shape and
  keeps the overlay in proportion when you resize it (you can turn this
  off in Settings).

Good to know
------------
- Live video uses WebRTC through Home Assistant. Cameras that don't
  support it in Home Assistant show a still picture, refreshed every
  few seconds, instead.
- Battery doorbells (such as Nest) take a few seconds to wake up and
  start streaming, and viewing uses some battery.
- It shows on top of normal and borderless-windowed apps, but not over
  games running in exclusive fullscreen.
- Settings are kept in %APPDATA%\DoorbellOverlay\. To remove the app,
  untick "Start with Windows", exit it from the tray, and delete the
  exe and that folder.
