# Credits & Acknowledgments

OverWatch Radio Console builds on decades of open-source amateur radio engineering, repeater linking infrastructure, digital voice bridging, and public safety telemetry. We gratefully acknowledge the projects, data providers, and pioneers below.

## Ecosystem & Software Integrations

- **DVSwitch Project (`Analog_Bridge`, `MMDVM_Bridge`, `DVSwitch.sh`, `pyUC`)** — Core digital voice bridging and USRP client architecture developed by the DVSwitch team (N4IRS, N4IRR, and contributors).
- **AllStarLink (ASL3 / Asterisk)** — Repeater and node linking infrastructure (`rpt`, `localplay`/`playback` telemetry).
- **Caddy Web Server** — Reverse proxy and automatic HTTPS management.

## Design Inspiration & Compatibility

- **WxScripts** — Originally written by Randy Hammock (KC6HUR) and maintained by Chris (W0ANM).
- **AutoSky** — Polled NWS county/zone feeds via cron and played pre-recorded or TTS alert banners alongside tail messages.
- **AutoSkyWarn (ASW)** — Created by Steve Mahler (KF5VH) around 2017 for AllStar DIAL; a shell-script suite using Festival and SoX to monitor and announce 49 types of NWS warnings, watches, advisories, and special weather statements.
- **Allmon, Allmon2 & Allmon3** — Allmon (AllStar Monitor) was originally created by Tim Sawyer (WD6AWP) in the early 2010s during the ACID and Limey Linux era of AllStarLink, with Allmon3 primarily developed by Jason McCormick (N8EI).
- **Supermon** — Built directly on top of Allmon2's codebase; Supermon (and later Supermon2, maintained by Paul Aidukas / KN2R and Dave / KB4FXC) added administrative shortcuts, system status metrics, log viewers, and external links, becoming a standard dashboard for HamVoIP users.
- **Announcement Manager** — Created by James Carnathan (N5AD). Thank you for your hard work building Announcement Manager and adding multi-node support.

## Public Data Feeds & TTS Engines

- **National Weather Service (NWS) API (`api.weather.gov`)** — Weather alerts and gridpoint forecast data.
- **USGS Earthquake Hazards Program (`earthquake.usgs.gov`)** — Seismic event feeds.
- **NIFC WFIGS (`arcgis.com`)** — Active wildfire perimeter data.
- **Piper TTS & Kokoro TTS** — Local neural text-to-speech synthesis engines.

## Key Contributors to Radio over IP & Digital Voice

- **Jim Dixon (WB6NIL, SK)** — Creator of `app_rpt` for Asterisk and founder of AllStarLink, pioneering open-source VoIP repeater linking and DSP USB radio interfaces.
- **Jonathan Naylor (G4KLX)** — Creator of MMDVM (Multi-Mode Digital Voice Modem) and core open-source gateways across D-STAR, DMR, Yaesu System Fusion (YSF), P25, NXDN, and POCSAG.
- **David Cameron (VE7LTD)** — Inventor of IRLP (Internet Radio Linking Project), who pioneered Linux-based VoIP repeater linking in the late 1990s.
- **Steve Zingman (N4IRS) & Mike (N4IRR)** — Co-developers of the DVSwitch suite, bridging analog AllStarLink/USRP audio with modern digital voice networks.
- **Mark Spencer** — Original creator of the open-source Asterisk PBX platform that underpins AllStarLink's telephony and repeater architecture.
