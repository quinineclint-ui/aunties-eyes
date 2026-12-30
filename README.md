# Auntie's Eyes

Self-hosted Windows property camera viewer for **EseeCloud / JA-D300** solar Wi-Fi camera kits (`KP2P` via local Node.js + `go2rtc` + `ffmpeg`), built to stay strictly on your home network (LAN/VPN).

## Key Features
- **Live Camera Grid & Resting Thumbnails** — uncropped feeds with slim OSD bars above each camera so battery, signal, and camera timestamps are never obscured.
- **Overhead Property Map** — 4-point perspective calibration, active line-of-sight cones, Emergency All-4 Live (auto-wakes on detection and pauses Rotate/Solar Saver until quiet), circular identity photo markers & live Info Packets, **permanent Compass Rose** with live **Sun bearing/shadow ray**, accurate **SVG Moon phase disc**, wind arrow, live Open-Meteo weather (rough Lat/Lon), on-camera brightness/IR/haze estimate, and **ambient living layers** (wind-swaying trees, seasonal/time-aware bird flocks, and real-time ADS-B aircraft via `adsb.lol` / OpenSky).
- **Auntie Voice + Text Command Bar** — search activity, log deliveries/guests, toggle lights/spotlight/siren, switch cameras, refresh weather filters, with safety tiers blocking high-risk commands from outdoor camera microphones.
- **Live Captions & Separate Transcript Archive (`CC`)** — live rolling captions tagged per camera, saved separately from Butler chat in `data/transcripts/YYYY-MM-DD/<Camera>.txt` with search and `.txt` export.
- **Manual & Alert Recordings** — per-camera `● REC` button saving to your chosen external folder (separate from camera/Hub storage) with orderly `YYYY-MM-DD\CHx_Name\...` filenames, `.json` description sidecars, and a configurable GB quota.
- **Screen Burn-In Shield** — classy micro pixel-shift (`1–3px`), gentle idle dimming, and subtle gradient wash (zero bouncing logos).
- **Selectable Audio & Spotlight Deterrents (`Deterrents`)** — 10 presets (Lion's Roar, Ghost Wailing, Guard Dog, Wolf Howl, Rattlesnake, Hawk Screech, Air Horn, Thunder Crack, Chains & Wind, Klaxon) with built-in synth previews, real CC0 `.mp3`/`.wav` upload slots (Freesound search links), cooldowns, quiet hours, **camera spotlight ON/OFF flash patterns** (`Solid ON`, `Slow Pulse`, `Alert Flash`, `Deterrent Flash`, 5–30s solar safety cap), and per-identity/category assignment (trusted family/pets stay silent unless assigned).
- **PTZ Auto-Track, Home Reset & Predictive Neighbor Handoff (`PTZ Track`)** — tracks moving objects on motorized PTZ cameras and returns to OG/Home (`preset_1`) after quiet time; predicts the next camera along the map trajectory and flashes a live handoff beam on the Property Map (wakes fixed cameras too).
- **Two-Owner Lock, Porch Kiosk & Vehicle Intelligence** — `scrypt`-hashed Owner PINs (`HttpOnly` cookies), isolated `/kiosk` notice & touchscreen signature board (off by default), advisory OCR fleet/agency classification, calibrated ground speed (`~MPH`), and Factory-vs-Observed trait inspection (local Ollama / optional Cloud Vision key / manual BOLO traits).

## Windows Quick Start
1. Download `eseeview-windows.zip` from the latest GitHub Release and extract it.
2. Double-click **`INSTALL-AND-START.bat`**.
3. Use your Desktop shortcuts: **Start Auntie's Eyes**, **Stop Auntie's Eyes**, and **Update Auntie's Eyes**.
4. **Auto-Update on Launch:** Every launch checks `releases/latest` (4s timeout) and installs any newer release automatically while keeping your `data\` folder, passwords, camera names, and map calibrations intact.

## Privacy & Security
- Keep Auntie's Eyes on your home LAN or VPN only. **Do not** port-forward ports `3000`, `1984`, `8554`, `10000`, `8000`, or `80` to the public internet.
- All personal files (`data/`, `kp2p.pass`, `vision.key`, recordings, transcripts, uploaded docs, biometrics) are strictly ignored via `.gitignore` and excluded from release zips.
