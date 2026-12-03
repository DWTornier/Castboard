<div align="center">

<img src="assets/icon-512.png" alt="Castboard" width="112" />

# Castboard

**A smart mirror that behaves like a product, not a Raspberry Pi demo.**

Design the layout visually, plug in sensors, and let the room decide what the mirror shows.

[![License: MIT](https://img.shields.io/badge/license-MIT-9E9E9E?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%207%2B-5C6BC0?style=flat-square)](https://github.com/DWTornier/Castboard)
[![.NET Framework](https://img.shields.io/badge/.NET%20Framework-4.8-7B61FF?style=flat-square)](https://dotnet.microsoft.com/)
[![CefSharp](https://img.shields.io/badge/CefSharp-109.1.110-26A69A?style=flat-square)](https://github.com/cefsharp/CefSharp)
[![Runtime](https://img.shields.io/badge/runtime-zero%20dependency%20Node-339933?style=flat-square)](castboard-node.mjs)
[![i18n](https://img.shields.io/badge/i18n-EN%20%7C%20ZH-FF8A65?style=flat-square)](#settings--internationalization)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-42A5F5?style=flat-square)](https://github.com/DWTornier/Castboard/pulls)

<br />

<img src="docs/screenshot-en.png" alt="Castboard studio — device sidebar, widget canvas and inspector" width="860" />

*One window: devices on the left, a snapping layout canvas in the middle, a live inspector on the right.*

</div>

---

## Why I built this

Most magic mirror projects end the same way: a wall of hand-tuned CSS, a config file nobody wants to open, and a refresh loop that breaks the moment you add a second screen. I wanted a mirror I could actually **design** — drag a clock into place, resize it, tweak its typography, and see the result immediately — while still owning every byte of data on my own LAN.

So Castboard is two things at once: a **visual editor** for the mirror, and a **native desktop app** that runs it. No account, no cloud dashboard, no telemetry, no subscription. The sync server is a single Node file you can read in one sitting.

It also talks to real hardware. An HLK-LD2450 mmWave radar on a USB serial adapter tells the mirror whether someone is standing in front of it, where they are, and how fast they're moving — and the layout rearranges itself accordingly.

## What makes it different

| | |
|---|---|
| **Design, don't configure** | A phone-home-screen-style editor: pick a widget, drop it on a 12×20 snapping grid, drag to move, drag the corner to resize. Anchors, typography, z-order, visibility and reflection-avoidance are all editable per element. |
| **One click from edit to mirror** | Mirror mode is its own borderless fullscreen window. `Esc` brings you straight back to the editor. Maximizing the editor is a separate, ordinary window action — the two never get confused. |
| **Hardware is a first-class citizen** | Devices and their attached hardware live in a tree on the left. Right-click a machine to register real cameras, microphones, or serial sensors. Hovering a sensor gives you an instant live preview. |
| **Live sensor previews** | Cameras open a real video stream, microphones draw a WebAudio waveform and level meter, and the radar plots moving targets as animated DOM elements with their X/Y coordinates. Day and night themes both work. |
| **Event-sourced, offline-first** | Every change is an event (`layout.set`, `sensor.set`, `hardware.set`, …) with last-write-wins conflict resolution and idempotent dedupe. Edits apply locally, queue in an outbox while offline, and replay when the node comes back. |
| **LAN sync without infrastructure** | `castboard-node.mjs` does UDP broadcast discovery, HTTP event gossip between peers, and static hosting — zero npm dependencies, no database, no hosted service. Cross-subnet peers can be added by URL and the mesh shares itself. |
| **Actually runs on old hardware** | CefSharp 109 + .NET Framework 4.8 means Windows 7/8/8.1 are supported. Perfect for the cheap mini PCs that usually end up behind a mirror. |
| **Bilingual, offline fonts** | Instant Simplified Chinese / English switching across the entire shell. A self-hosted Material Symbols icon font and a bundled, versioned font library mean no CDN and no system-font surprises. |
| **Material You, properly** | The window frame, titlebar controls, sidebar rows, cards and ripples follow the same measured design language as [material-you-theme-netease](https://github.com/solstice23/material-you-theme-netease) — 60 px header, 36 px circular window controls, 40 px capsule nav rows, and a draggable sidebar. |

<div align="center">
<img src="docs/screenshot-radar.png" alt="Live radar preview with target coordinates" width="720" />
<br />
<em>Hover the radar sensor: two tracked targets, live coordinates, distance rings, ±60° field of view.</em>
</div>

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│  Castboard.exe   (WinForms + CefSharp 109, .NET 4.8)          │
│                                                              │
│  ┌───────────────┐   ┌────────────────────────────────────┐  │
│  │ MainForm      │   │ MirrorForm  (separate fullscreen)  │  │
│  │ devices+studio│   │ renders Layout only, Esc to exit   │  │
│  └───────┬───────┘   └──────────────┬─────────────────────┘  │
│          │  http://127.0.0.1:8787  │                        │
│  ┌───────▼─────────────────────────▼──────────────────────┐  │
│  │ Server.cs — static host + /castboard/* event API        │  │
│  │            UDP discovery · gossip · map proxy           │  │
│  └───────┬─────────────────────────────────────┬──────────┘  │
│          │                                     │              │
│  ┌───────▼────────┐                  ┌─────────▼───────────┐  │
│  │ Radar.cs       │                  │ peers on the LAN    │  │
│  │ COM port 256000│                  │ (event gossip)      │  │
│  │ LD2450 frames  │                  └─────────────────────┘  │
│  └────────────────┘                                          │
└──────────────────────────────────────────────────────────────┘

Frontend (vanilla ES5-friendly JS, no build step):
  store.js ............ event replay, outbox, LWW, sensors
  discovery.js ........ LAN peers + controller election
  devices.js .......... device tree, hardware registry, live previews
  studio.js ........... grid editor, inspector, automation rules
  widgets.js .......... render/update widget library
  layout-runtime.js ... applies layout + sensor rules to the mirror
  i18n.js ............. runtime DOM translation (EN / ZH)
  fullscreen.js ....... mirror-mode state machine
```

The same frontend also runs standalone against `castboard-node.mjs` — useful if you want to develop the UI in a normal browser without building the C# shell.

## Quick start

### Desktop app (recommended)

Prerequisites: Windows 7+, [.NET SDK](https://dotnet.microsoft.com/download) (or VS 2022 Build Tools), and the [Visual C++ 2019 Redistributable](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist).

```powershell
# From the repository root
powershell -ExecutionPolicy Bypass -File .\client\build.ps1

# Launch
.\client\bin\x64\Release\Castboard.exe
```

`build.ps1` syncs the frontend into `client/web` and builds the WinForms shell. If you want LAN access to the local server, grant the URL once as administrator:

```powershell
netsh http add urlacl url=http://+:8787/ user=Everyone
```

The first `dotnet build` needs network access to restore the CefSharp and Newtonsoft.Json packages. After that, everything runs offline.

### Web-only development

```bash
node castboard-node.mjs --port 8787 --udp-port 8788
# open http://127.0.0.1:8787/
```

No `npm install`. No bundler. Edit a JS file, refresh the page.

## Hardware: mmWave presence sensing

Castboard speaks the HLK-LD2450 protocol directly over a CH340E USB-serial adapter.

| Wire | Radar → adapter | Notes |
|---|---|---|
| Power | `5V` → `VCC` | USB supplies 5 V / >200 mA; no extra PSU |
| Ground | `GND` → `GND` | Common ground |
| Data | `TX` → `RX` | Crossed |
| Data | `RX` → `TX` | Crossed |

Serial settings are `256000 8N1`. The radar streams 30-byte frames at ~10 Hz:

```
AA FF 03 00 | 3 × (x, y, speed, resolution as u16 LE) | 55 CC
```

Coordinates are sign-and-magnitude — bit 15 set means positive, the lower 15 bits are the magnitude — in millimetres, with speed in cm/s. `Radar.cs` parses all three target slots and publishes a `sensor.set` event carrying `presence`, the full target track, and the nearest distance. That event is what drives the layout's automation rules, so "someone walked up" can expand the commute map while "nobody here" collapses everything back to a clock.

> Windows 7 needs the CH341SER driver. Prefer an MJPEG-capable camera — the Win7 UVC stack is unhappy with H.264 webcams.

## Settings & internationalization

The gear button in the sidebar opens a two-pane settings dialog:

- **General** — switch between Simplified Chinese and English instantly, and choose the interface typeface. The mirror canvas keeps whatever fonts you set in the layout.
- **About** — version, update check against GitHub Releases, and author information.

Language and font preferences, sidebar width, and day/night mode are all stored locally. The sidebar divider is draggable; double-click it to reset to the default width.

## The bundled font library

Widget typography is never a text field you have to guess at. The inspector gives you two dropdowns — **font family** and **variant** (weight + italic) — populated from a library that ships inside the application:

| Family | Kind | Variants |
|---|---|---|
| Inter | variable sans | 300–900, each with italic |
| Roboto | variable sans | 300–900, each with italic |
| Playfair Display | variable serif | 300–900, each with italic |
| JetBrains Mono | variable monospace | 300–900, each with italic |
| Noto Sans SC | Simplified Chinese sans | Regular / Bold |
| Noto Serif SC | Simplified Chinese serif | Regular / Bold |

All files live in `app/fonts/` alongside a `manifest.json` that declares the families, variants, files and `unicode-range` splits (Latin and CJK subsets load independently). `build.ps1` copies the entire `app/` tree into `client/web/`, so the exe, the editor window and the mirror window all serve the exact same bytes offline.

**Sync without shipping binaries over the wire:** a Layout stores a stable font ID (`cb:inter` + variant `700`), never a font name or a path. `fonts.manifest.set` is a normal event in the existing stream, so the ~14 KB catalog gossips to every LAN peer while the heavy `.woff2` files stay local to each installation. Add a font by dropping the file into `app/fonts/`, bumping `manifest.version` and rebuilding — every window and machine resolves the new ID the same way.

The mirror also renders upstream of the editor: entering fullscreen publishes the current layout and binds it first, and a missing layout falls back to the built-in default rather than a blank screen. Edits are debounced into `layout.set` events, and a `storage` listener pushes changes into the separate mirror window immediately instead of waiting for the next poll.

## Automation rules

Layouts carry declarative rules evaluated against sensor state:

```json
[
  { "id": "away",
    "when": { "sensor": "presence", "equals": "away", "forMs": 60000 },
    "set": { "clock": { "col": 3, "row": 0, "anchor": "top-center" } },
    "hideOthers": true },
  { "id": "home",
    "when": { "sensor": "presence", "equals": "home", "forMs": 0 },
    "set": { "map": { "col": 0, "row": 4, "rowSpan": 15 } },
    "packOthers": "top" }
]
```

Rules can reposition, resize, show, hide, or pack other elements. They're editable as JSON in the inspector, or you can insert the sample set with one click.

## Roadmap

- [ ] Cross-machine camera / microphone preview over the LAN (WebRTC)
- [ ] More widget types and a plugin-style widget registry
- [ ] Zone filtering and per-target gestures from the LD2450
- [ ] Additional map providers with local key management
- [ ] Packaging as a signed installer

## Contributing

Issues and pull requests are welcome. The codebase intentionally has no framework and no build step for the frontend — if you can write JavaScript, you can change the mirror. For larger ideas, open an issue first so we can agree on the shape.

## License

[MIT](LICENSE) © 2026 DWTornier

<div align="center">
<sub>Built for a mirror that should feel like an appliance, not a hobby project.</sub>
</div>
