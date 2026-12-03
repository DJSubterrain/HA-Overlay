# HA Overlay – Doorbell Overlay for Windows

A small Windows tray app that pops up a live picture-in-picture of your video doorbell when someone presses it, then hides itself again. It uses [Home Assistant](https://www.home-assistant.io/) to know when the bell is pressed and to stream the video.

- Stays hidden until the doorbell rings, then appears on top of your windows **without stealing focus**
- Live video via Home Assistant's WebRTC (falls back to a refreshing still if a camera doesn't support it)
- Choose the monitor, then **drag a frame** to place and size the overlay, or snap it to a corner
- Remembers the camera's shape and keeps the overlay in proportion
- Countdown that pauses while your mouse is over it, a close button and a sound toggle
- Optional chime on the PC and start with Windows

## Download

Get `DoorbellOverlay-win-x64.zip` from the [Releases](../../releases) page (or from the latest run on the [Actions](../../actions) tab). It is self-contained: nothing else needs installing on Windows 10/11 x64.

The exe isn't code-signed, so Windows SmartScreen may warn on first run: choose **More info → Run anyway**.

## Setup

1. Run `DoorbellOverlay.exe`. The Settings window opens.
2. Enter your Home Assistant address (e.g. `http://homeassistant.local:8123`, or your external https address to use it away from home).
3. In Home Assistant, open your profile → **Security** → **Long-lived access tokens**, create a token and paste it in. It's stored encrypted for your Windows account (DPAPI).
4. Click **Test connection**, then pick the doorbell press entity (e.g. `event.front_door_chime`) and the camera entity.
5. Pick a monitor and click **Set position…** to drag the frame into place. **Identify monitors** shows a number on each screen.
6. Click **Test overlay**, tick **Start with Windows** if wanted, and **Save**.

The tray icon menu has **Show front door now**, **Set position…**, **Settings…** and **Exit**; double-click it to view the camera any time.

## Notes

- Battery doorbells (e.g. Nest) take a few seconds to wake and start streaming.
- It shows over normal and borderless-windowed apps, not over exclusive-fullscreen games.
- Settings live in `%APPDATA%\DoorbellOverlay\`.

## Building

Requires the .NET 8 SDK.

```
dotnet publish -c Release --self-contained true -p:Shareable=true -o publish
```

Without `-p:Shareable=true` the build uses the author's own Home Assistant defaults. Leave off `--self-contained true` for a ~1.3 MB exe that needs the .NET 8 Desktop Runtime.

GitHub Actions builds on every push to `main`. Push a tag like `v1.0.0` to publish a release with the zip attached.
