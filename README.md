# Auntie's Eyes

Self-hosted Windows property camera viewer for **EseeCloud / JA-D300** solar Wi-Fi camera kits (`KP2P` via local Node.js + `go2rtc` + `ffmpeg`), built to stay strictly on your home network (LAN/VPN).

## Key Features
- **Unified Hands-Free Command Center (`v8.0`)** — one calm bottom dock (**Auto-Pilot**, glowing **`Hey Auntie`** continuous wake-word voice pill, categorized **Tools Hub**, **Wall TV** zero-touch auto-hide mode, and **Customize Studio** with 5 themes, custom accent color, 10ft+ reading scale, blur/radius sliders, widget toggles, and Export/Import theme JSON).
- **Live Camera Grid & Resting Thumbnails** — uncropped feeds with slim OSD bars above each camera so battery, signal, and camera timestamps are never obscured.
- **Overhead Property Map** — 4-point perspective calibration, active line-of-sight cones, Emergency All-4 Live (auto-wakes on detection and pauses Rotate/Solar Saver until quiet), circular identity photo markers & live Info Packets, **permanent Compass Rose** with live **Sun bearing/shadow ray**, accurate **SVG Moon phase disc**, wind arrow, live Open-Meteo weather (rough Lat/Lon), on-camera brightness/IR/haze estimate, and **ambient living layers** (wind-swaying trees, seasonal/time-aware bird flocks, and real-time ADS-B aircraft via `adsb.lol` / OpenSky).
- **Auntie Voice + Text Command Bar** — search activity, log deliveries/guests, toggle lights/spotlight/siren, switch cameras, refresh weather filters, with safety tiers blocking high-risk commands from outdoor camera microphones.
- **Live Captions & Separate Transcript Archive (`CC`)** — live rolling captions tagged per camera, saved separately from Butler chat in `data/transcripts/YYYY-MM-DD/<Camera>.txt` with search and `.txt` export.
- **Manual & Alert Recordings** — per-camera `● REC` button saving to your chosen external folder (separate from camera/Hub storage) with orderly `YYYY-MM-DD\CHx_Name\...` filenames, `.json` description sidecars, and a configurable GB quota.
- **Screen Burn-In Shield** — classy micro pixel-shift (`1–3px`), gentle idle dimming, and subtle gradient wash (zero bouncing logos).
- **Selectable Audio & Spotlight Deterrents (`Deterrents`)** — 10 presets (Lion's Roar, Ghost Wailing, Guard Dog, Wolf Howl, Rattlesnake, Hawk Screech, Air Horn, Thunder Crack, Chains & Wind, Klaxon) with built-in synth previews, real CC0 `.mp3`/`.wav` upload slots (Freesound search links), cooldowns, quiet hours, **camera spotlight ON/OFF flash patterns** (`Solid ON`, `Slow Pulse`, `Alert Flash`, `Deterrent Flash`, 5–30s solar safety cap), and per-identity/category assignment (trusted family/pets stay silent unless assigned).
- **PTZ Auto-Track, Home Reset, Predictive Handoff & Sentry Search (`PTZ Track` / `Sentry`)** — tracks moving objects on motorized PTZ cameras, sweeps for lost targets during alerts (**Sentry Search Mode**), and returns to OG/Home (`preset_1`) after quiet time; predicts the next camera along the map trajectory and flashes a live handoff/scan beam on the Property Map (wakes fixed cameras too).
- **Multi-Method Detection Verification & False-Positive Learning (`Verify AI`)** — requires multi-frame consensus, real movement/displacement (fixing the All-Live motion feedback loop), and shape/size sanity checks before alerting or triggering Emergency mode; includes one-click **False Positive** / **Real ✓** buttons to learn recurring false spots.
- **Fast-Load & Smart Rotation** — lookahead pre-warms the next camera before switching, waits for the first live frame before starting the countdown, speeds up FFmpeg startup, caches WebRTC vs. MSE per camera, and keeps a warm standby grace window between switches.
- **Audio I/O & Customizable Visual Soundboard (`Soundboard`)** — live camera mic listening (`/api/audio-in/<ch>/stream` via `kp2p.js --audio-out`), PC speaker output selector (`setSinkId`), PC mic selector for recording custom clips, and a movable/resizable soundboard with custom images, uploaded audio clips, and PC/Camera/Both speaker routing.
- **Movable Floating Boxes (`Boxes`)** — drag, resize, minimize, lock, adjust opacity/scale, and dock Talkbox & Comms, Soundboard, Map Info Packet, Detection Feedback, and Alert Toasts with saved browser layouts.
- **Auto SD-Until-Detection HD Boost** — keeps idle, rotating, and co-viewed cameras in fast SD (`stream=1`) and switches *only* the detecting camera to full HD (`stream=0`) with an `HD·DET` badge until quiet.
- **Privacy-Scrubbed Bug Report (`Report Bug`)** — collects app version, pipeline health, camera load times, and recent errors (auto-scrubbing passwords, keys, Hub IPs, EseeIDs, and GPS coordinates) to save locally, copy, or draft a GitHub Issue.
- **Two-Owner Lock, Porch Kiosk & Vehicle Intelligence** — `scrypt`-hashed Owner PINs (`HttpOnly` cookies), isolated `/kiosk` notice & touchscreen signature board (off by default), advisory OCR fleet/agency classification, calibrated ground speed (`~MPH`), and Factory-vs-Observed trait inspection (local Ollama / optional Cloud Vision key / manual BOLO traits).

## Windows Quick Start (Automatic — Zero Copy/Paste)
Paste this one line into **PowerShell** (works for brand-new installs **and** upgrades from older `EseeView` / `Auntie's Eyes` folders):
```powershell
irm https://raw.githubusercontent.com/quinineclint-ui/aunties-eyes/main/setup-online.ps1 | iex
```
It automatically installs to `%LOCALAPPDATA%\AuntiesEyes`, **finds and migrates your existing `data\` folder** (cameras, password, map, identities, soundboard, transcripts) and `go2rtc.exe`, cleans legacy `EseeView` shortcuts and temp files, installs `Node.js` / `go2rtc` / `ffmpeg` if missing, creates Desktop shortcuts (**Start / Stop / Update Auntie's Eyes**), and launches `http://localhost:3000`.

*Prefer a single double-click file?* Download **`INSTALL-AUNTIES-EYES.bat`** (standalone or inside the release zip) and run it — it handles everything in one place (app install, automatic `data\` migration, Node/go2rtc/ffmpeg, optional Python YOLOv8 AI Worker, Desktop shortcuts, and launch).

- **Auto-Update on Launch:** Every launch checks `releases/latest` (4s timeout) and installs any newer release automatically while keeping your `data\` folder, passwords, camera names, and map calibrations intact.

## Privacy & Security
- Keep Auntie's Eyes on your home LAN or VPN only. **Do not** port-forward ports `3000`, `1984`, `8554`, `10000`, `8000`, or `80` to the public internet.
- All personal files (`data/`, `kp2p.pass`, `vision.key`, recordings, transcripts, uploaded docs, biometrics) are strictly ignored via `.gitignore` and excluded from release zips.
