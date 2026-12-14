# MASTER / SPACE — 3U Studio Rack Mastering & Coloration Processor

**Live Web App (GitHub Pages):** https://illsound-cmd.github.io/master-space/

`docs/index.html` is a zero-dependency, self-contained standalone build (~681 KB) with all seven `AudioWorklet` DSP engines, bundled Latin hardware `.woff2` fonts (`Barlow Condensed`, `Inter`, `JetBrains Mono`), and `@breezystack/lamejs` MP3 encoding inline — ready to run directly on GitHub Pages or offline in any modern browser.

---

## Signal Flow & Architecture

```text
[INPUT] ──► [1. EQ] ──► [2. COMP] ──┬──────────────────┬──────────────────┐
                                    ▼ (Dry 0 dB)       ▼ [3. CRUSH PAR]   ▼ [4. SPACE PAR]
                                    ▼◄─────────────────┴──────────────────┘
                            [CREATIVE SUM (96-Sample PDC-Locked)]
                                    │
                                    ▼
                            [5. LIMIT] ──► [OUTPUT TRIM / MONO / BS.1770-4 METERS]
```

- **1. EQ:** 5-band stereo parametric & dynamic EQ (`12 dB/oct` HPF, Low Shelf, dynamic sidechain-controlled Mud Bell, Presence Bell, `S = 0.65` Crispy Air Shelf).
- **2. COMP:** Stereo-linked VCA glue compressor with toggleable `80 Hz` Butterworth sidechain HPF, `6 dB` soft knee, and dedicated GR LED meter.
- **3. CRUSH [PAR]:** Parallel multiband bitcrusher & ZOH resampler built on a 65-tap Blackman-windowed sinc linear-phase 3-band crossover (`32`-sample exact latency), `4–24` bit TPDF quantizer, and jittered clock resampler.
- **4. SPACE [PAR]:** Stereo pre-delay, 4-stage LFO-modulated allpass diffuser, 8-tap early reflections, and 8-channel unitary Hadamard FDN tank with `CATHEDRAL` and `TUNNEL` macro topologies plus separated `24 dB/oct` `LO CUT` and `12 dB/oct` `HI CUT` Butterworth return filters.
- **5. LIMIT:** `48`-tap polyphase `1X / 2X / 4X` true-peak lookahead brickwall limiter (`64`-sample fixed latency across all oversampling factors).
- **Zero-Stretch Sample-Rate Locking & Offline Export:** Parses raw WAV/MP3/FLAC headers to lock both live `AudioContext` and `OfflineAudioContext` strictly to the source file's native sample rate, trims exact `96`-sample PDC pre-roll on export, and renders **24-bit / 16-bit PCM WAV** and **320 kbps stereo MP3**.
- **Built-In Demo & Factory Presets:** Includes a deterministic 4-bar `88 BPM` Boom-Bap demo loop (`44.1 kHz`) plus 4 calibrated presets (`01_CATHEDRAL_CRISPY_MASTER`, `02_LOFI_MPC_GRIT_88`, `03_TUNNEL_SUB_GLUE`, `04_CLEAN_AIR_TRANSPARENCY`), `A/B` compare, and `Undo/Redo`.

---

## Development & Verification

```bash
npm install
npm run dev              # Local Vite dev server
npm test                 # Run DSP & export Vitest suite (23 tests)
npm run build:standalone # Rebuild dist/ + standalone docs/index.html
```

---

## License & Third-Party Notices

Licensed under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for verified dependency notices, including `@breezystack/lamejs` (`LGPL-3.0`) and `@fontsource/*` (`OFL-1.1`).
