#!/usr/bin/env python3
"""
End-to-end Playwright verification suite for MASTER / SPACE.
Usage:
    python3 tests/e2e/verify_app.py [url] [screenshot_dir]
Defaults:
    url            = http://localhost:4173
    screenshot_dir = ./screenshots
"""

import math
import os
import re
import struct
import sys
import time
from typing import List, Tuple
from playwright.sync_api import sync_playwright, Page


EXPECTED_WORKLETS = [
    "eq-processor.js",
    "comp-processor.js",
    "crush-processor.js",
    "space-processor.js",
    "pdc-sum-processor.js",
    "limiter-processor.js",
    "output-meter-processor.js",
]


def generate_test_wav(path: str, sample_rate: int, duration_sec: float = 2.0) -> int:
    """Generate a 16-bit stereo PCM WAV with a multi-harmonic boom-bap test signal."""
    num_frames = int(round(sample_rate * duration_sec))
    num_channels = 2
    bits_per_sample = 16
    byte_rate = sample_rate * num_channels * (bits_per_sample // 8)
    block_align = num_channels * (bits_per_sample // 8)
    data_size = num_frames * block_align

    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_size,
        b"WAVE",
        b"fmt ",
        16,
        1,
        num_channels,
        sample_rate,
        byte_rate,
        block_align,
        bits_per_sample,
        b"data",
        data_size,
    )

    samples = bytearray(data_size)
    two_pi = 2.0 * math.pi
    for i in range(num_frames):
        t = i / sample_rate
        # Boom-bap harmonic test blend: 80 Hz sub + 260 Hz mud + 2.8 kHz presence + 10.5 kHz air
        # Modulate with gentle 2 Hz pulse so compressor & dynamic mud EQ engage naturally
        env = 0.65 + 0.35 * math.sin(two_pi * 2.0 * t)
        mono = env * (
            0.35 * math.sin(two_pi * 80.0 * t)
            + 0.25 * math.sin(two_pi * 260.0 * t)
            + 0.15 * math.sin(two_pi * 2800.0 * t)
            + 0.10 * math.sin(two_pi * 10500.0 * t)
        )
        # Slight stereo width difference for stereo correlation/mono checks
        left_val = max(-0.98, min(0.98, mono + 0.05 * math.sin(two_pi * 440.0 * t)))
        right_val = max(-0.98, min(0.98, mono - 0.05 * math.sin(two_pi * 440.0 * t)))
        l_int = max(-32768, min(32767, int(round(left_val * 32767.0))))
        r_int = max(-32768, min(32767, int(round(right_val * 32767.0))))
        struct.pack_into("<hh", samples, i * 4, l_int, r_int)

    with open(path, "wb") as f:
        f.write(header)
        f.write(samples)
    return num_frames


def parse_and_verify_wav24(path: str, expected_sr: int, expected_frames: int, ceiling_db: float) -> Tuple[float, float]:
    """Parse 24-bit stereo WAV file and verify structure, frame count, peak ceiling, and non-silent RMS."""
    with open(path, "rb") as f:
        raw = f.read()

    if len(raw) < 44 or raw[0:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise AssertionError(f"Invalid RIFF/WAVE header in {path}")

    offset = 12
    fmt_data = None
    pcm_data = None
    while offset + 8 <= len(raw):
        chunk_id = raw[offset : offset + 4]
        chunk_size = struct.unpack_from("<I", raw, offset + 4)[0]
        chunk_start = offset + 8
        chunk_end = chunk_start + chunk_size
        if chunk_id == b"fmt ":
            fmt_data = raw[chunk_start:chunk_end]
        elif chunk_id == b"data":
            pcm_data = raw[chunk_start:chunk_end]
        offset = chunk_end + (chunk_size % 2)

    assert fmt_data is not None and len(fmt_data) >= 16, "Missing fmt chunk in exported WAV"
    assert pcm_data is not None, "Missing data chunk in exported WAV"

    audio_fmt, channels, sample_rate, _byte_rate, _block_align, bits_per_sample = struct.unpack_from(
        "<HHIIHH", fmt_data, 0
    )
    assert audio_fmt == 1, f"Expected PCM format 1, got {audio_fmt}"
    assert channels == 2, f"Expected 2 channels, got {channels}"
    assert sample_rate == expected_sr, f"Expected sample rate {expected_sr}, got {sample_rate}"
    assert bits_per_sample == 24, f"Expected 24-bit WAV, got {bits_per_sample}"

    bytes_per_frame = channels * (bits_per_sample // 8)
    assert len(pcm_data) % bytes_per_frame == 0, "Corrupt WAV data byte length"
    actual_frames = len(pcm_data) // bytes_per_frame
    assert actual_frames == expected_frames, (
        f"Sample-rate / PDC frame mismatch: expected {expected_frames} frames, got {actual_frames}"
    )

    peak = 0.0
    sq_sum = 0.0
    total_samples = actual_frames * channels
    scale = 8388608.0
    for idx in range(0, len(pcm_data), 3):
        b0 = pcm_data[idx]
        b1 = pcm_data[idx + 1]
        b2 = pcm_data[idx + 2]
        val = b0 | (b1 << 8) | (b2 << 16)
        if val & 0x800000:
            val -= 0x1000000
        norm = val / scale
        abs_norm = abs(norm)
        if abs_norm > peak:
            peak = abs_norm
        sq_sum += norm * norm

    rms = math.sqrt(sq_sum / total_samples)
    rms_db = 20.0 * math.log10(max(rms, 1e-12))
    max_allowed_peak = (10.0 ** (ceiling_db / 20.0)) + 0.01

    assert peak <= max_allowed_peak, (
        f"Exported WAV peak {peak:.5f} exceeded ceiling {ceiling_db} dBTP limit ({max_allowed_peak:.5f})"
    )
    assert rms_db > -40.0, f"Exported WAV appears silent or too quiet: RMS = {rms_db:.2f} dBFS"
    return peak, rms_db


def parse_and_verify_mp3_320(path: str, expected_sr: int) -> int:
    """Parse MP3 bitstream headers and verify MPEG-1 Layer III, 320 kbps, expected sample rate."""
    with open(path, "rb") as f:
        data = f.read()

    assert len(data) > 50 * 1024, f"Exported MP3 too small ({len(data)} bytes) for 2s @ 320 kbps"

    pos = 0
    # Skip ID3v2 tag if present
    if len(data) >= 10 and data[0:3] == b"ID3":
        tag_size = (
            ((data[6] & 0x7F) << 21)
            | ((data[7] & 0x7F) << 14)
            | ((data[8] & 0x7F) << 7)
            | (data[9] & 0x7F)
        )
        pos = 10 + tag_size

    sr_table_mpeg1 = {0: 44100, 1: 48000, 2: 32000}
    valid_frames = 0
    first_frame_verified = False

    while pos + 4 <= len(data):
        b0 = data[pos]
        b1 = data[pos + 1]
        if b0 == 0xFF and (b1 & 0xE0) == 0xE0:
            version_id = (b1 >> 3) & 0x03
            layer_id = (b1 >> 1) & 0x03
            b2 = data[pos + 2]
            bitrate_idx = (b2 >> 4) & 0x0F
            sr_idx = (b2 >> 2) & 0x03
            padding = (b2 >> 1) & 0x01

            # MPEG-1 (3) + Layer III (1) -> b1 & 0xFE == 0xFA (0xFA or 0xFB)
            if version_id == 3 and layer_id == 1 and bitrate_idx == 14 and sr_idx in sr_table_mpeg1:
                frame_sr = sr_table_mpeg1[sr_idx]
                assert frame_sr == expected_sr, f"Expected MP3 sample rate {expected_sr}, got {frame_sr}"
                assert (b1 & 0xFE) == 0xFA, f"Expected MPEG-1 Layer III header byte 0xFA/0xFB, got {hex(b1)}"
                frame_len = (144 * 320000) // frame_sr + padding
                if pos + frame_len <= len(data):
                    valid_frames += 1
                    first_frame_verified = True
                    pos += frame_len
                    continue
        pos += 1

    assert first_frame_verified and valid_frames >= 20, (
        f"Failed to verify valid MPEG-1 Layer III 320 kbps frames (found {valid_frames})"
    )
    return valid_frames


def parse_number_from_text(text: str) -> float:
    cleaned = text.strip()
    if cleaned.upper().startswith("-INF"):
        return -60.0
    m = re.search(r"[-+]?\d+(?:\.\d+)?", cleaned)
    if not m:
        raise ValueError(f"Could not parse numeric value from {text!r}")
    return float(m.group(0))


def get_knob_value(page: Page, param_id: str) -> float:
    knob = page.locator(f'[data-param="{param_id}"]')
    aria_val = knob.get_attribute("aria-valuenow")
    if aria_val is not None:
        try:
            return float(aria_val)
        except ValueError:
            pass
    val_text = page.locator(f'[data-param="{param_id}"] .knob-value').inner_text()
    return parse_number_from_text(val_text)


def get_knob_drag_center(page: Page, param_id: str) -> Tuple[float, float]:
    dial = page.locator(
        f'[data-param="{param_id}"] .knob-dial, '
        f'[data-param="{param_id}"] .knob-cap, '
        f'[data-param="{param_id}"] svg'
    ).first
    if dial.count() > 0:
        box = dial.bounding_box()
        if box:
            return box["x"] + box["width"] / 2.0, box["y"] + box["height"] / 2.0
    knob = page.locator(f'[data-param="{param_id}"]')
    box = knob.bounding_box()
    assert box is not None, f"Could not get bounding box for knob {param_id}"
    return box["x"] + box["width"] / 2.0, box["y"] + box["height"] * 0.42


def wait_until(predicate, timeout_sec: float = 6.0, interval_sec: float = 0.1, err_msg: str = "Condition timed out"):
    deadline = time.time() + timeout_sec
    last_val = None
    while time.time() < deadline:
        last_val = predicate()
        if last_val:
            return last_val
        time.sleep(interval_sec)
    raise AssertionError(f"{err_msg} (last={last_val!r})")


def run_e2e(url: str, screenshot_dir: str) -> None:
    os.makedirs(screenshot_dir, exist_ok=True)
    wav_44_path = "/tmp/e2e_test_44100.wav"
    wav_48_path = "/tmp/e2e_test_48000.wav"
    export_wav_path = "/tmp/export_test.wav"
    export_mp3_path = "/tmp/export_test.mp3"

    frames_44 = generate_test_wav(wav_44_path, 44100, 2.0)
    frames_48 = generate_test_wav(wav_48_path, 48000, 2.0)
    assert frames_44 == 88200
    assert frames_48 == 96000

    console_errors: List[str] = []
    page_errors: List[str] = []
    failed_responses: List[str] = []
    worklet_statuses: dict[str, int] = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path="/usr/bin/google-chrome",
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        context = browser.new_context(
            viewport={"width": 1440, "height": 760},
            accept_downloads=True,
        )
        page = context.new_page()

        def on_console(msg):
            if msg.type == "error":
                console_errors.append(msg.text)

        def on_pageerror(exc):
            page_errors.append(str(exc))

        def on_response(resp):
            if resp.status >= 400:
                failed_responses.append(f"{resp.status} {resp.url}")
            for w in EXPECTED_WORKLETS:
                if w in resp.url:
                    worklet_statuses[w] = resp.status

        page.on("console", on_console)
        page.on("pageerror", on_pageerror)
        page.on("response", on_response)

        print(f"[E2E] Navigating to {url} ...")
        page.goto(url, wait_until="networkidle")

        # ------------------------------------------------------------------
        # Check 1: First-click PLAY start
        # ------------------------------------------------------------------
        print("[E2E] Check 1: First-click PLAY start & AudioWorklets...")
        page.wait_for_selector("#vfd-preset-name", state="visible", timeout=10000)
        page.wait_for_selector("#vfd-sample-rate", state="visible", timeout=10000)

        preset_text = page.locator("#vfd-preset-name").inner_text().strip()
        assert "01_CATHEDRAL_CRISPY_MASTER" in preset_text, f"Unexpected initial preset: {preset_text}"

        sr_text = page.locator("#vfd-sample-rate").inner_text().strip()
        assert "44.1" in sr_text and "kHz" in sr_text, f"Unexpected initial sample rate VFD: {sr_text}"

        page.click("#btn-play")

        wait_until(
            lambda: page.evaluate(
                """() => {
                    const dbg = window.__MASTER_SPACE_DEBUG__;
                    if (!dbg) return false;
                    const info = dbg.getContextInfo();
                    const tr = dbg.getTransport();
                    return info.state === 'running' && tr.isPlaying && tr.currentTime > 0.25;
                }"""
            ),
            timeout_sec=8.0,
            err_msg="AudioContext failed to enter running state on first PLAY click",
        )

        # Wait ~1.0s total from play and verify context, timecode advancement & meters
        page.wait_for_timeout(900)
        ctx_info = page.evaluate("() => window.__MASTER_SPACE_DEBUG__.getContextInfo()")
        assert ctx_info["state"] == "running", f"Expected AudioContext running, got {ctx_info}"
        assert ctx_info["sampleRate"] == 44100, f"Expected 44100 Hz live context, got {ctx_info}"

        tr1 = page.evaluate("() => window.__MASTER_SPACE_DEBUG__.getTransport()")
        page.wait_for_timeout(350)
        tr2 = page.evaluate("() => window.__MASTER_SPACE_DEBUG__.getTransport()")
        assert tr2["currentTime"] > tr1["currentTime"], (
            f"Timecode did not advance during playback: {tr1['currentTime']} -> {tr2['currentTime']}"
        )

        meters = page.evaluate("() => window.__MASTER_SPACE_DEBUG__.getMeters()")
        assert meters["leftRmsDb"] > -60.0, f"Expected active left RMS meter > -60 dB, got {meters}"
        assert meters["rightRmsDb"] > -60.0, f"Expected active right RMS meter > -60 dB, got {meters}"

        # Chromium AudioWorklet.addModule() fetches run on the worklet thread and are not
        # surfaced via page.on("response"), so verify all 7 worklet assets return HTTP 200.
        fetched_worklets = page.evaluate(
            """async (files) => {
                const res = {};
                for (const f of files) {
                    const r = await fetch(new URL('worklets/' + f, window.location.href).href);
                    res[f] = r.status;
                }
                return res;
            }""",
            EXPECTED_WORKLETS,
        )
        for w in EXPECTED_WORKLETS:
            status = worklet_statuses.get(w) or fetched_worklets.get(w)
            assert status == 200, f"Worklet {w} did not return HTTP 200: {fetched_worklets}"

        # Ensure Top Global Bar fits inside the 1440px chassis without clipping GLOBAL BYPASS
        bar_check = page.evaluate(
            """() => {
                const bar = document.querySelector('.global-bar');
                const bypass = document.querySelector('#btn-global-bypass');
                if (!bar || !bypass) return null;
                const barRect = bar.getBoundingClientRect();
                const bypassRect = bypass.getBoundingClientRect();
                return {
                    scrollWidth: bar.scrollWidth,
                    clientWidth: bar.clientWidth,
                    barRight: barRect.right,
                    bypassRight: bypassRect.right,
                };
            }"""
        )
        assert bar_check is not None, "Missing .global-bar or #btn-global-bypass"
        assert bar_check["bypassRight"] <= bar_check["barRight"] + 1.0, (
            f"#btn-global-bypass overflows .global-bar: {bar_check}"
        )
        print("[E2E] Check 1 PASSED.")

        # ------------------------------------------------------------------
        # Check 2: All 5 Modules & Screenshots (captured while playing)
        # ------------------------------------------------------------------
        print("[E2E] Check 2: Module focus, screenshots, bypass & space mode toggles...")
        module_shots = [
            ("eq", "01_eq.png"),
            ("comp", "02_comp.png"),
            ("crush", "03_crush.png"),
            ("space", "04_space.png"),
            ("limit", "05_limit.png"),
        ]
        for mod_id, filename in module_shots:
            node = page.locator(f"#node-{mod_id}")
            node.click()
            wait_until(
                lambda m=mod_id: "is-focused" in (page.locator(f"#node-{m}").get_attribute("class") or ""),
                timeout_sec=3.0,
                err_msg=f"#node-{mod_id} did not acquire .is-focused",
            )
            page.wait_for_timeout(250)
            shot_path = os.path.join(screenshot_dir, filename)
            page.screenshot(path=shot_path)

            if mod_id == "crush":
                bypass_btn = page.locator("#bypass-crush")
                before_pressed = bypass_btn.get_attribute("aria-pressed")
                bypass_btn.click()
                page.wait_for_timeout(120)
                after_pressed = bypass_btn.get_attribute("aria-pressed")
                assert before_pressed != after_pressed, (
                    f"#bypass-crush aria-pressed did not toggle ({before_pressed} -> {after_pressed})"
                )
                # Restore active state
                bypass_btn.click()
                page.wait_for_timeout(120)

            if mod_id == "space":
                tunnel_btn = page.locator("#btn-space-tunnel")
                cathedral_btn = page.locator("#btn-space-cathedral")
                tunnel_btn.click()
                wait_until(
                    lambda: tunnel_btn.get_attribute("aria-pressed") == "true",
                    timeout_sec=3.0,
                    err_msg="#btn-space-tunnel did not activate",
                )
                cathedral_btn.click()
                wait_until(
                    lambda: cathedral_btn.get_attribute("aria-pressed") == "true",
                    timeout_sec=3.0,
                    err_msg="#btn-space-cathedral did not activate",
                )

        # Return to EQ and stop before sample-rate file upload tests
        page.click("#node-eq")
        page.click("#btn-stop")
        page.wait_for_timeout(150)
        print("[E2E] Check 2 PASSED.")

        # ------------------------------------------------------------------
        # Check 3: Sample-Rate Lock Anti-Stretch (44.1 kHz & 48.0 kHz)
        # ------------------------------------------------------------------
        print("[E2E] Check 3: Sample-Rate Lock Anti-Stretch (44.1 kHz & 48.0 kHz)...")
        page.locator("#file-input").set_input_files(wav_44_path)
        wait_until(
            lambda: page.evaluate(
                """() => {
                    const info = window.__MASTER_SPACE_DEBUG__.getContextInfo();
                    return info.trackSampleRate === 44100 && Math.abs(info.duration - 2.0) <= 0.02;
                }"""
            ),
            timeout_sec=8.0,
            err_msg="44.1 kHz WAV did not lock to 44100 Hz / 2.00s",
        )
        sr_44_text = page.locator("#vfd-sample-rate").inner_text().strip()
        assert "44.1" in sr_44_text, f"Expected VFD 44.1 kHz, got {sr_44_text}"

        page.locator("#file-input").set_input_files(wav_48_path)
        wait_until(
            lambda: page.evaluate(
                """() => {
                    const info = window.__MASTER_SPACE_DEBUG__.getContextInfo();
                    return info.trackSampleRate === 48000 && Math.abs(info.duration - 2.0) <= 0.02;
                }"""
            ),
            timeout_sec=8.0,
            err_msg="48.0 kHz WAV did not lock to 48000 Hz / 2.00s",
        )
        sr_48_text = page.locator("#vfd-sample-rate").inner_text().strip()
        assert "48" in sr_48_text and "kHz" in sr_48_text, f"Expected VFD 48.0 kHz, got {sr_48_text}"

        page.click("#btn-play")
        wait_until(
            lambda: page.evaluate(
                """() => {
                    const info = window.__MASTER_SPACE_DEBUG__.getContextInfo();
                    return info.state === 'running' && info.sampleRate === 48000;
                }"""
            ),
            timeout_sec=8.0,
            err_msg="AudioContext failed to lock to 48000 Hz on 48 kHz track playback",
        )
        page.wait_for_timeout(400)
        page.click("#btn-stop")
        page.wait_for_timeout(150)
        print("[E2E] Check 3 PASSED.")

        # ------------------------------------------------------------------
        # Check 4: Knob Interactions (Drag, Shift+Drag, Double-Click, Entry)
        # ------------------------------------------------------------------
        print("[E2E] Check 4: Knob drag, Shift+Drag, double-click reset, numeric entry...")
        page.click("#node-eq")
        page.wait_for_timeout(150)

        v0 = get_knob_value(page, "eqBand5Gain")
        assert abs(v0 - 3.2) < 0.05, f"Expected initial eqBand5Gain=3.2, got {v0}"

        cx, cy = get_knob_drag_center(page, "eqBand5Gain")
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx, cy - 40, steps=10)
        page.mouse.up()
        page.wait_for_timeout(120)

        v1 = get_knob_value(page, "eqBand5Gain")
        normal_delta = v1 - v0
        assert normal_delta > 0.2, f"Expected vertical drag (-40px) to increase eqBand5Gain, {v0} -> {v1}"

        edited_text = page.locator("#preset-edited-flag").inner_text().strip()
        assert "*EDITED" in edited_text, f"Expected *EDITED flag after knob tweak, got {edited_text!r}"

        # Fine Shift+Drag (-40px)
        page.keyboard.down("Shift")
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx, cy - 40, steps=10)
        page.mouse.up()
        page.keyboard.up("Shift")
        page.wait_for_timeout(120)

        v2 = get_knob_value(page, "eqBand5Gain")
        fine_delta = v2 - v1
        assert 0.0 < fine_delta < normal_delta, (
            f"Expected Shift+Drag delta ({fine_delta:.3f}) to be > 0 and smaller than normal drag ({normal_delta:.3f})"
        )

        # Double-click resets to default (+3.2 dB)
        page.mouse.dblclick(cx, cy)
        page.wait_for_timeout(150)
        v_reset = get_knob_value(page, "eqBand5Gain")
        assert abs(v_reset - 3.2) < 0.05, f"Expected double-click reset to +3.2 dB, got {v_reset}"

        # Click numeric value element, type 5.5, press Enter
        val_el = page.locator('[data-param="eqBand5Gain"] .knob-value')
        val_el.click()
        page.wait_for_timeout(80)
        inline_input = page.locator('[data-param="eqBand5Gain"] input')
        if inline_input.count() > 0:
            inline_input.first.fill("5.5")
            inline_input.first.press("Enter")
        else:
            page.keyboard.press("Control+a")
            page.keyboard.type("5.5")
            page.keyboard.press("Enter")
        page.wait_for_timeout(120)

        v_entered = get_knob_value(page, "eqBand5Gain")
        assert abs(v_entered - 5.5) < 0.05, f"Expected numeric entry +5.5 dB, got {v_entered}"
        print("[E2E] Check 4 PASSED.")

        # ------------------------------------------------------------------
        # Check 5: A/B Compare & UNDO / REDO
        # ------------------------------------------------------------------
        print("[E2E] Check 5: UNDO / REDO & A/B compare...")
        page.click("#btn-undo")
        page.wait_for_timeout(100)
        v_undo = get_knob_value(page, "eqBand5Gain")
        assert abs(v_undo - 3.2) < 0.05, f"Expected UNDO to return to +3.2 dB, got {v_undo}"

        page.click("#btn-redo")
        page.wait_for_timeout(100)
        v_redo = get_knob_value(page, "eqBand5Gain")
        assert abs(v_redo - 5.5) < 0.05, f"Expected REDO to return to +5.5 dB, got {v_redo}"

        page.click("#btn-ab")
        page.wait_for_timeout(100)
        v_slot_b = get_knob_value(page, "eqBand5Gain")
        assert abs(v_slot_b - 3.2) < 0.05, f"Expected Slot B eqBand5Gain to be +3.2 dB, got {v_slot_b}"

        page.click("#btn-ab")
        page.wait_for_timeout(100)
        v_slot_a = get_knob_value(page, "eqBand5Gain")
        assert abs(v_slot_a - 5.5) < 0.05, f"Expected Slot A eqBand5Gain to return to +5.5 dB, got {v_slot_a}"
        print("[E2E] Check 5 PASSED.")

        # ------------------------------------------------------------------
        # Check 6: Offline Export Verification (24-bit WAV & 320 kbps MP3)
        # ------------------------------------------------------------------
        print("[E2E] Check 6: Offline Export Verification (24-bit WAV & 320 kbps MP3 on 48 kHz track)...")
        page.select_option("#export-format", "wav24")
        with page.expect_download(timeout=30000) as dl_wav:
            page.click("#btn-export")
        dl_wav.value.save_as(export_wav_path)

        wav_peak, wav_rms_db = parse_and_verify_wav24(
            export_wav_path, expected_sr=48000, expected_frames=96000, ceiling_db=-0.3
        )
        print(f"[E2E] Exported 24-bit WAV verified: 96000 frames @ 48000 Hz, peak={wav_peak:.5f}, rms={wav_rms_db:.2f} dBFS")

        page.select_option("#export-format", "mp3_320")
        with page.expect_download(timeout=30000) as dl_mp3:
            page.click("#btn-export")
        dl_mp3.value.save_as(export_mp3_path)

        mp3_frames = parse_and_verify_mp3_320(export_mp3_path, expected_sr=48000)
        print(f"[E2E] Exported 320 kbps MP3 verified: {mp3_frames} MPEG-1 Layer III frames @ 48000 Hz")
        print("[E2E] Check 6 PASSED.")

        # ------------------------------------------------------------------
        # Final Zero-Error Assertions
        # ------------------------------------------------------------------
        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        assert not failed_responses, f"Failed network responses (>=400) detected: {failed_responses}"

        browser.close()

    print("ALL E2E CHECKS PASSED")


def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:4173"
    screenshot_dir = sys.argv[2] if len(sys.argv) > 2 else "./screenshots"
    run_e2e(url, screenshot_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
