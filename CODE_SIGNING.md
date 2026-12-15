# Code signing policy

HA Overlay's Windows releases are to be code signed so Windows can show who published them and doesn't warn about an unknown app.

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

This is subject to acceptance into the SignPath Foundation open-source programme. Until then, Windows releases are unsigned.

## What is signed

- `HA-Overlay-<version>-win-setup.exe` – the installer
- `HA-Overlay-<version>-win-portable.exe` – the portable version
- `HA Overlay.exe` inside `HA-Overlay-<version>-win-x64.zip`, and the copy the installer installs

Only files built from this repository's public source, by its GitHub Actions workflow on GitHub-hosted runners, are submitted for signing. Nothing built on a personal computer is signed.

## Team roles

| Role | Who |
|---|---|
| Author, reviewer and approver | [William Reynolds (@DJSubterrain)](https://github.com/DJSubterrain) |

Every change is made in this repository. A release is signed only when the project owner publishes it by tagging a version (`vX.Y.Z`), which starts the release build.

## Privacy

HA Overlay talks only to the Home Assistant server you set it up with, plus:

- **GitHub**, to check for new versions (*Settings › About*; can be turned off).
- **Apple's iTunes Search**, only if *Look up cover art* is on in *Settings › Media player*, and only with the artist, title and album of the track playing.

It sends no usage data or analytics anywhere. Settings, history and your access token stay on your computer (the token encrypted with your system's keychain where available).
