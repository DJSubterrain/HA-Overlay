# HA Overlay

A small tray app for **Windows, macOS and Linux** that pops up a live picture-in-picture of your video doorbell when someone presses it, with a grid of **quick controls** (lights, switches, scenes, locks…) you can also open from anywhere with a keyboard shortcut. It uses [Home Assistant](https://www.home-assistant.io/) for everything.

- Stays out of the way until the doorbell rings, then appears on top of your windows **without stealing focus**
- Live video through Home Assistant's WebRTC (falls back to a refreshing still if a camera doesn't support it). Each camera can also be set to **pictures only**, and the "live view unavailable" message can be turned off
- **Up to 4 cameras**, each with its own trigger (a doorbell press, or a motion sensor turning on); switch between them with ‹ › in the overlay
- **Quick controls**: add lights, switches, fans, scenes, scripts, buttons, locks, covers, media players and sensors; choose 1–6 columns; drag to reorder; rename
  - **Thermostats** get **+ / −** buttons (or scroll over them) to change the temperature
  - **Sensor tiles** read naturally: dates count down (*Today*, *Tomorrow*, *Thursday*, *in 12 days* – handy for bin day), times show as *5 min ago* / *in 2 h*, doors and windows say *Open* / *Closed*
  - **Pages**: split your buttons across tabs (e.g. *Home*, *Heating*); scroll over the tabs to flip between them
  - lights show their colour and brightness; **scroll over a light to dim or brighten it**
  - locks need a second tap, so a stray click can't unlock the door
- **Global shortcuts** for each view – camera alone, camera with quick controls (default `Ctrl+Alt+D`, `⌘⌥D` on a Mac), quick controls alone, and the media player – press again to close
- Pick the monitor, then **drag a frame** to place and size it, or snap it to a corner; keeps the camera's shape
- Countdown that pauses while your mouse is over it; start at login
- **Chime on the computer**: three built-in sounds or your own mp3/ogg/wav, a volume slider, and a choice per camera (e.g. ding-dong for the doorbell, silent for motion)
- **Timers from Home Assistant** in their own small window: timers you set by voice on any ESPHome voice assistant (ESP32 satellites, Voice Preview Edition, converted Echo Dots – via the Timer list entities in Home Assistant 2026.12+) and timer helpers started from a dashboard, the phone app or an automation
  - show them counting down from the start, or only when they finish
  - six designs: flip clock, glass, LED kitchen timer, nixie tubes, progress ring, egg-timer dial – with any number colour from a colour wheel
  - pause, resume, +1 min and cancel (these act in Home Assistant too); drag a timer to move it, or place it with a frame (Settings › Timers › Set position…)
  - **Dismiss** also stops a voice assistant that's ringing, and stopping it on the device dismisses it on the computer – but only for devices that give Home Assistant a stop button (e.g. `button.…_stop_ringing`, as converted Echo Dots do) and a ringing sensor (`binary_sensor.…_timer_ringing`). Other devices keep ringing until stopped on the device; you can add these two entities to your own ESPHome devices
  - **Dismiss a timer helper once, everywhere** – it closes on your other computers running HA Overlay too. For a wall dashboard or anything else, HA Overlay fires the event `ha_overlay_timer_dismissed` with the timer's `entity_id`, for your automations to use; fire the same event yourself to close the timer on the computer. Needs an administrator's token
  - your own alert sound (or two new built-in ones), repeating until dismissed, and a finished animation to catch your eye: pulse, fireworks, liquid wave, ripples, shake or rainbow glow – always, or only when the sound is off
- **Quick controls in their own window** (optional, Settings › Quick controls › Window): with its own window title for window rules, shown beside the camera when someone rings, closing with it, and draggable by its header. In the camera's window, it's titled `HA Overlay – Quick controls` when it's showing only the controls
- **Works away from home** – add your Home Assistant Link (or other https) address as a *remote address* (*Find it* fills it in) and the app switches to it when the local address can't be reached, then back once you're home. It also tells you when the connection has been lost for a couple of minutes, and when it's back
- **Match your Home Assistant theme** – *Settings › Appearance › Colours* copies a theme's accent, backgrounds, text and corner rounding into every window (its dark mode, if it has one; light-only themes give just the accent). Effects that come from card add-ons, like frosted glass, aren't copied
- **Export and import settings** – one file with your whole setup, sounds and pictures included, to copy to another computer or keep as a backup. The access token is only included if you tick the box
- **Drag the camera by its title bar** – on every system, Wayland included; the spot is remembered
- **Dashboard popup** – one view of any of your Home Assistant dashboards in a small window, for anything the built-in tiles can't do. Its header has a view picker, refresh, keep-on-top, open-in-browser and close; drag it to move, drag its edges to resize, and it opens the same next time. It can hide Home Assistant's own sidebar and header so you see just the cards. Open it from the tray menu, its own shortcut, or a tray-icon click; set it up in *Settings › Dashboard popup*. It signs in with the app's token, kept in memory only
- **Notifications** – a desktop notification (and, if you like, a push to phones through the Home Assistant app) when something changes: parcel updates, the washing machine or dishwasher finishing, a door opening. Pick the device and the change in *Settings › Notifications*. Phone alerts can also be set to work while the PC is off: HA Overlay then adds a small automation to Home Assistant for that alert, and removes it with the alert
- **Messages from your automations** – any automation can show a notification on the PC by firing the `ha_overlay_notify` event (title, message, optional camera picture, optional PC name, and `important` to show during Do not disturb)
- **Do not disturb** – quiet hours (overnight is fine, any days) that hold back doorbell popups, chimes and desktop notifications, plus *Pause for 1 hour / 4 hours* in the tray menu. It can also follow your phone's own Do not disturb (Android's Do Not Disturb sensor or iPhone Focus from the Home Assistant app, or a speaker's Do not disturb switch), so its night-time schedule silences the PC too
- **History** – rings (with a picture), alerts and messages in *Settings › History*, with filters and Clear history. Rings held back by Do not disturb show as **Missed rings** in the tray menu
- **Media player** for any Home Assistant media player (Music Assistant, Spotify, Google Cast, Sonos, TVs…)
  - album art, title and artist, a seek bar, play/pause, previous/next, shuffle, repeat, volume and mute, and on/off – each shown only if that player supports it
  - open it from the tray menu or its own shortcut; pick between players in its header, drag it anywhere, and scroll over it to change the volume
  - accent colour: the same as the app, taken from the album art, or any colour you choose
  - if a player doesn't send album art, the cover can be looked up online (Apple's iTunes search – only the artist, title and album are sent; can be turned off)
  - background: the blurred album art, the album art itself, or your own picture, with zoom and opacity
  - **Music Assistant** players get a library button: play your favourites, playlists, albums and radio stations, with search
  - optional **“now playing”** notification with the album art when the track changes
- **Updates itself** from GitHub Releases (Windows installer and Linux AppImage; on macOS and the portable, zip and .deb builds it tells you about new versions and opens the download page); checks every hour to once a week – you choose in Settings › About – and shows a notification when a new version is out
- Six frame designs (none, minimal, accent, glow, gradient, bezel) and a drop shadow, all in your accent colour

## Download

Get the latest build from the [Releases](../../releases) page:

| System | File |
|---|---|
| Windows 10/11 | `…-win-setup.exe` (installer), `…-win-portable.exe` (one file, no install) or `…-win-x64.zip` (a folder, no install – extract it and run `HA Overlay.exe`; handy where .exe downloads are blocked) |
| macOS (Apple Silicon) | `…-mac-arm64.dmg` |
| macOS (Intel) | `…-mac-x64.dmg` |
| Linux | `….AppImage` (any distro) or `….deb` (Debian, Ubuntu, Mint) |

The app isn't code-signed, so the first launch needs one extra step:

- **Windows:** SmartScreen may say "Windows protected your PC" – choose **More info → Run anyway**.
- **macOS:** open the app once, then go to **System Settings › Privacy & Security** and click **Open Anyway**.
- **Linux (AppImage):** make it executable (`chmod +x HA-Overlay-*.AppImage`) and run it.

## Phone app (Android)

A small companion app, `HA-Overlay-<version>-android.apk` on the release page, that adds **home screen widgets** – they work in any launcher (Pixel, Nova, Pinnacle…).

- **Light button**: one Home Assistant light, switch, fan or toggle helper as a square button (a 1 × 1 widget). Add one for each light and place them anywhere. Tap to switch: the button lights up the moment you tap it. Its icon matches the device – a bulb, a plug, a fan or a toggle.
- **Themes** for each button: clear glass or smoked glass (your wallpaper shows through, with the glass strength you like), **Material You** (your wallpaper's colours, following light and dark mode), **Light** (frosted white) or **Dark** (near black). Material You, Light and Dark need Android 12 or later.
- Uses your home address, and your remote address (Home Assistant Cloud or other https) when you're out – the same as the desktop app.
- **Import from the desktop app**: in HA Overlay on your computer, *Settings › Export*, then *Import settings…* in the phone app. The addresses come across, the token too if you ticked it, and your quick-control lights and switches are ticked for the first widget. Or type the address and a long-lived access token (Home Assistant › your profile › Security).
- The buttons change as soon as you tap them. Changes made elsewhere (a wall switch, Alexa) show when Android next refreshes widgets – about every 15 minutes – or when you open the app.

## Setup

1. Start the app. Settings opens the first time.
2. **Connection:** enter your Home Assistant address (e.g. `http://homeassistant.local:8123`, or your external https address to use it away from home) and a **long-lived access token** (your HA profile › Security). The token is encrypted with your system keychain. Click **Test connection**.
3. **Cameras:** pick your camera and what pops it up – the entity that changes when the doorbell is pressed (e.g. `event.front_door_chime`) or a motion sensor. Add more cameras (up to 4) if you like.
4. **Quick controls:** search and add the things you want buttons for, choose the number of columns.
5. **Shortcuts:** click a key box and press your combination – one for each view you want a shortcut for.
6. **Placement:** choose a monitor and click **Set position…** to drag the frame into place.
7. Click **Preview** to try it, then **Save**.

The tray icon menu has **Show <camera>** for each camera, **Camera with quick controls**, **Quick controls**, **Media player**, **Settings…** and **Quit**. On Windows and Linux, clicking the tray icon opens the view you choose in *Settings › Shortcuts* (camera alone, camera with quick controls, quick controls alone, or the media player), and clicking again closes it.

With **Start when I log in** on, **When it starts at login** chooses what you see: nothing (it waits in the tray), a short "running" notification, or the Settings window. Opening the app yourself always shows Settings.

## Notes

- Battery doorbells (e.g. Nest) take a few seconds to wake and start streaming.
- It shows over normal and borderless-windowed apps, not over exclusive-fullscreen games.
- **Linux on Wayland:** Wayland doesn't let apps keep a window above others, position their own windows or use a global shortcut, so use the tray icon, and turn on the timers' **desktop notification** so a finished timer can't stay hidden. On **KDE Plasma** you can keep the timers (or the camera) on top yourself with a window rule: *System Settings → Window Management → Window Rules → Add New…*, set **Window title** to *Exact match* `HA Overlay – Timers` (or `HA Overlay – Camera`, `HA Overlay – Quick controls`, `HA Overlay – Media player`), then add the properties **Keep above other windows: Force – Yes** and **Skip taskbar: Force – Yes**. An X11 session gets the full experience.
- Settings live in the app's data folder (`%APPDATA%\HA Overlay` on Windows, `~/Library/Application Support/HA Overlay` on macOS, `~/.config/HA Overlay` on Linux).
- On Windows, the first run picks up the non-secret settings of the older *Doorbell Overlay* app if it finds them; you only need to enter your token again.

## Building

Requires Node.js 22 or newer.

```
npm ci
node node_modules/electron/install.js   # newer npm versions skip install scripts
npm start                                # run it
npm run dist                             # build installers for this system
```

GitHub Actions builds Windows, macOS and Linux on every push to `main` (downloads on the Actions tab). Publishing a release with a tag like `v2.0.0` attaches the installers to it.

The original Windows-only version (C# / WinForms) is kept in [`legacy/`](legacy/).

## Licence and code signing

HA Overlay is open source under the [MIT licence](LICENSE).

Windows releases are being set up for code signing: free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). See the [code signing policy](CODE_SIGNING.md).

## 2.10.1
- Android: the words on a lit (amber) button are sharp now. The dark shadow that helps white words stand out on glass is no longer drawn under the dark words of a lit button.

## 2.10.2
- Android: a lit button now looks lit rather than solid: still glass, warmed through, with the light glowing from the bulb and an amber edge.
- Android: square buttons (on by default, Android 12 and later), and your own name for each button, or "Use room names" to fill them in from your Home Assistant areas.

## 2.10.3
- Android: a widget that loses its setup (for example when the launcher gives it a new number) takes back the setup that was saved for it, and setups are written straight away. A short log of what the widgets did is shown in the app (Copy the log), to help find any problem that is left.

## 2.10.4
- Android: the log also says what size the launcher gave each widget and whether its keys are square or stretched, and why.

## 2.10.5
- Android: square buttons follow the widget as you resize it. The widget hands the launcher a layout for each button size and the launcher picks the one that fits, so it no longer waits for Android to tell it the new size. Small squares get smaller words and a one-line name.

## 2.10.6
- Android: each name box in the widget setup starts with the name in use, so it can be edited instead of typed from scratch.

## 2.10.7
- Android: a crash is written to the app log (Copy the log) before Android closes the app, and if the square layouts fail on a phone the widget uses stretched keys instead of crashing.

## 2.10.8
- Android: Glass lights asks for one row (its minimum height is 40 dp, one cell by Android's rule), so launchers add it as 4 x 1.

## 2.11.0
- Android: new **Glass tile** widget – one light or switch as a single glass button. Add one for each light you want and place them anywhere; each has its own name and glass.
- Android: taps respond faster. Only the widgets showing that light are redrawn, the new state is taken from Home Assistant's answer instead of waiting and asking again, the log is written in the background, and an unreachable address is given up on sooner.

## 2.11.1
- Android: fixed a crash when adding a Glass lights or Glass tile widget, or saving its setup (a missing network-state permission).

## 2.11.2
- Android: a tap reaches the app straight away instead of waiting in Android's queue behind other apps' messages, so the button changes sooner.
- Android: a button no longer flips back after a tap when the light takes a moment to report its new state; it keeps the new state while it checks for up to 5 seconds. A tap also brings the other buttons up to date (at most every 30 seconds), so lights switched elsewhere show their state.

## 2.11.3
- Android 12 and later: a button lights up or dims the instant you tap it. Each button is now a toggle that the launcher switches itself, before the app has even started, and the app then switches the light.
- Android: the log says how long each tap took to reach Home Assistant.

## 2.11.4
- Android 12 and later: the bulb changes colour together with the glow the instant you tap, and the "On"/"Off" words are left out (the glow shows it), so a button never shows a lit glass that says "Off". Words still appear for anything unusual, such as "Offline".
- Android: no more flicker when you tap a button again before the last tap has finished – an earlier, slower tap can no longer redraw the button after a later one. A button is no longer redrawn after a tap unless the light did not follow.

## 2.11.5
- Android: tapping a button several times in quick succession no longer stalls. The app lets go of each tap as soon as Home Assistant has the command, and checks that the light followed in the background, instead of making the next tap wait for that check. Commands go out in the order they were tapped, and when a button is tapped again before its command has gone, only the latest one is sent.

## 2.12.0
- Android: the widget is now **Light button** – one button for one light, switch, fan or toggle helper; add one for each. The "Glass lights" row widget is gone: remove any you have and add buttons instead.
- Android 12 and later: each button has a theme – clear glass, smoked glass, Material You (your wallpaper's colours), Light or Dark.
- Android: a button's icon matches the device – a bulb for lights, a plug for switches, a fan for fans, a toggle for helpers.

## 2.12.1
- Android: a button no longer goes back to off after you switch a light on. A refresh that was already under way when you tapped (every 15 minutes, after an update, or when the app opens) could finish just after the tap and show the light's state from before it; refreshes now leave a button alone for 15 seconds after it is tapped. The button also waits up to 10 seconds, instead of 5, for a slow light to report its new state.

## 2.12.2
- Timers keep showing after Home Assistant restarts. The app used to look for timers only once when it reconnected, which could be before Home Assistant had loaded them, and then missed every new timer until the app was restarted.
- Timers from a newly added voice assistant show up without restarting the app.

## 2.13.0
- Dismissing a finished timer helper now dismisses it on your other computers running HA Overlay as well, and tells Home Assistant (event `ha_overlay_timer_dismissed`), so a dashboard on another screen can close its own "time's up" – and the other way round. Needs an administrator's token
