import {
  AudioTrackInfo,
  IMasterSpaceEngine,
  TransportState
} from '../../core/audioEngineTypes';
import { ExportFormat } from '../../core/parameterSchema';
import { StateStore, StoreSnapshot } from '../../core/stateStore';
import { WaveformScrubber } from '../components/WaveformScrubber';

function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  const mm = String(mins).padStart(2, '0');
  const ss = secs.toFixed(1).padStart(4, '0');
  return `${mm}:${ss}`;
}

function formatSampleRate(sr: number): string {
  if (!Number.isFinite(sr) || sr <= 0) return '44.1 kHz';
  const khz = sr / 1000;
  return sr % 100 === 0 ? `${khz.toFixed(1)} kHz` : `${khz.toFixed(2)} kHz`;
}

export class GlobalBar {
  public readonly element: HTMLElement;
  private readonly store: StateStore;
  private readonly engine: IMasterSpaceEngine;

  private readonly presetSelect: HTMLSelectElement;
  private readonly vfdPresetName: HTMLSpanElement;
  private readonly presetEditedFlag: HTMLSpanElement;
  private readonly btnPresetPrev: HTMLButtonElement;
  private readonly btnPresetNext: HTMLButtonElement;
  private readonly btnPresetSave: HTMLButtonElement;
  private readonly savePopover: HTMLDivElement;
  private readonly saveInput: HTMLInputElement;
  private readonly btnSaveConfirm: HTMLButtonElement;
  private readonly btnSaveCancel: HTMLButtonElement;

  private readonly fileInput: HTMLInputElement;
  private readonly btnLoadFile: HTMLButtonElement;
  private readonly btnDemo: HTMLButtonElement;
  private readonly btnPlay: HTMLButtonElement;
  private readonly playLed: HTMLSpanElement;
  private readonly playLabel: HTMLSpanElement;
  private readonly btnStop: HTMLButtonElement;
  private readonly btnLoop: HTMLButtonElement;
  private readonly loopLed: HTMLSpanElement;

  private readonly scrubber: WaveformScrubber;
  private readonly vfdTimecode: HTMLSpanElement;
  private readonly vfdTrackName: HTMLSpanElement;
  private readonly vfdSampleRate: HTMLSpanElement;

  private readonly btnAb: HTMLButtonElement;
  private readonly abLed: HTMLSpanElement;
  private readonly abLabel: HTMLSpanElement;
  private readonly btnCopyAb: HTMLButtonElement;
  private readonly btnUndo: HTMLButtonElement;
  private readonly btnRedo: HTMLButtonElement;

  private readonly exportFormatSelect: HTMLSelectElement;
  private readonly btnExport: HTMLButtonElement;
  private readonly exportLabel: HTMLSpanElement;
  private readonly exportProgressFill: HTMLDivElement;

  private readonly btnGlobalBypass: HTMLButtonElement;
  private readonly globalBypassLed: HTMLSpanElement;

  private lastTrackRef: AudioTrackInfo | null = null;
  private lastPresetKey = '';

  constructor(store: StateStore, engine: IMasterSpaceEngine) {
    this.store = store;
    this.engine = engine;

    this.element = document.createElement('header');
    this.element.className = 'global-bar';

    // 1. Nameplate
    const brandGroup = document.createElement('div');
    brandGroup.className = 'global-group';
    const brandPlate = document.createElement('div');
    brandPlate.className = 'brand-plate';
    brandPlate.innerHTML = `
      <div class="brand-title">MASTER<span class="brand-slash">/</span>SPACE</div>
      <div class="brand-subtitle">3U MASTERING PROCESSOR</div>
    `;
    brandGroup.appendChild(brandPlate);

    // 2. Preset Section
    const presetGroup = document.createElement('div');
    presetGroup.className = 'global-group';

    const presetVfd = document.createElement('div');
    presetVfd.className = 'vfd-screen preset-vfd-wrap';
    presetVfd.title = 'Click to choose Factory or User Preset';

    const presetTop = document.createElement('div');
    presetTop.className = 'preset-vfd-top';
    const presetTag = document.createElement('span');
    presetTag.textContent = 'PROGRAM PRESET';
    this.presetEditedFlag = document.createElement('span');
    this.presetEditedFlag.id = 'preset-edited-flag';
    this.presetEditedFlag.className = 'preset-edited-flag';
    presetTop.append(presetTag, this.presetEditedFlag);

    const presetBottom = document.createElement('div');
    presetBottom.className = 'preset-vfd-bottom';
    this.vfdPresetName = document.createElement('span');
    this.vfdPresetName.id = 'vfd-preset-name';
    this.vfdPresetName.className = 'vfd-preset-name';
    const caret = document.createElement('span');
    caret.className = 'preset-caret';
    caret.textContent = '▾';
    presetBottom.append(this.vfdPresetName, caret);

    this.presetSelect = document.createElement('select');
    this.presetSelect.id = 'preset-select';
    this.presetSelect.className = 'preset-select-overlay';
    this.presetSelect.setAttribute('aria-label', 'Select Mastering Preset');

    presetVfd.append(presetTop, presetBottom, this.presetSelect);

    this.btnPresetPrev = this.createAluButton('btn-preset-prev', 'PREV', 'Previous Preset');
    this.btnPresetNext = this.createAluButton('btn-preset-next', 'NEXT', 'Next Preset');
    this.btnPresetSave = this.createAluButton('btn-preset-save', 'SAVE', 'Save Custom User Preset');

    // Inline VFD Save Popover (non-blocking)
    this.savePopover = document.createElement('div');
    this.savePopover.className = 'preset-save-popover';
    this.saveInput = document.createElement('input');
    this.saveInput.type = 'text';
    this.saveInput.id = 'preset-save-input';
    this.saveInput.className = 'preset-save-input';
    this.saveInput.maxLength = 32;
    this.saveInput.placeholder = 'USER_MASTER_NAME';
    this.btnSaveConfirm = document.createElement('button');
    this.btnSaveConfirm.type = 'button';
    this.btnSaveConfirm.className = 'rack-btn rack-btn--dark rack-btn--compact';
    this.btnSaveConfirm.textContent = 'SAVE';
    this.btnSaveCancel = document.createElement('button');
    this.btnSaveCancel.type = 'button';
    this.btnSaveCancel.className = 'rack-btn rack-btn--dark rack-btn--compact';
    this.btnSaveCancel.textContent = 'ESC';
    this.savePopover.append(this.saveInput, this.btnSaveConfirm, this.btnSaveCancel);

    presetGroup.append(presetVfd, this.btnPresetPrev, this.btnPresetNext, this.btnPresetSave);

    // 3. Transport & Loader Section
    const transportGroup = document.createElement('div');
    transportGroup.className = 'global-group';

    this.fileInput = document.createElement('input');
    this.fileInput.id = 'file-input';
    this.fileInput.type = 'file';
    this.fileInput.accept = '.wav,.mp3,.flac,audio/*';
    this.fileInput.hidden = true;

    this.btnLoadFile = this.createAluButton(
      'btn-load-file',
      'LOAD WAV/MP3',
      'Load WAV, MP3, or FLAC audio file (locked to native sample rate)'
    );
    this.btnDemo = this.createAluButton('btn-demo', 'DEMO', 'Load built-in 88 BPM Boom-Bap demo loop');

    this.btnPlay = document.createElement('button');
    this.btnPlay.id = 'btn-play';
    this.btnPlay.type = 'button';
    this.btnPlay.className = 'rack-btn rack-btn--dark';
    this.btnPlay.setAttribute('aria-pressed', 'false');
    this.btnPlay.title = 'Play / Pause (Space)';
    this.playLed = document.createElement('span');
    this.playLed.className = 'hw-led hw-led--green';
    this.playLabel = document.createElement('span');
    this.playLabel.textContent = 'PLAY';
    this.btnPlay.append(this.playLed, this.playLabel);

    this.btnStop = document.createElement('button');
    this.btnStop.id = 'btn-stop';
    this.btnStop.type = 'button';
    this.btnStop.className = 'rack-btn rack-btn--dark';
    this.btnStop.textContent = 'STOP';
    this.btnStop.title = 'Stop and rewind to start';

    this.btnLoop = document.createElement('button');
    this.btnLoop.id = 'btn-loop';
    this.btnLoop.type = 'button';
    this.btnLoop.className = 'rack-btn rack-btn--dark';
    this.btnLoop.setAttribute('aria-pressed', 'true');
    this.btnLoop.title = 'Toggle playback loop';
    this.loopLed = document.createElement('span');
    this.loopLed.className = 'hw-led is-lit';
    const loopLbl = document.createElement('span');
    loopLbl.textContent = 'LOOP';
    this.btnLoop.append(this.loopLed, loopLbl);

    const transportVfd = document.createElement('div');
    transportVfd.className = 'vfd-screen transport-vfd';

    this.scrubber = new WaveformScrubber((sec) => {
      this.engine.seek(sec);
    });

    const vfdMeta = document.createElement('div');
    vfdMeta.className = 'transport-vfd-meta';
    this.vfdTimecode = document.createElement('span');
    this.vfdTimecode.className = 'vfd-timecode';
    this.vfdTimecode.textContent = '00:00.0 / 00:10.9';
    this.vfdTrackName = document.createElement('span');
    this.vfdTrackName.className = 'vfd-track-name';
    this.vfdTrackName.textContent = 'DEMO 88BPM';
    this.vfdSampleRate = document.createElement('span');
    this.vfdSampleRate.id = 'vfd-sample-rate';
    this.vfdSampleRate.className = 'vfd-sample-rate';
    this.vfdSampleRate.textContent = '44.1 kHz';
    vfdMeta.append(this.vfdTimecode, this.vfdTrackName, this.vfdSampleRate);

    transportVfd.append(this.scrubber.element, vfdMeta);

    transportGroup.append(
      this.fileInput,
      this.btnLoadFile,
      this.btnDemo,
      this.btnPlay,
      this.btnStop,
      this.btnLoop,
      transportVfd
    );

    // 4. Compare / History / Export / Bypass
    const utilityGroup = document.createElement('div');
    utilityGroup.className = 'global-group';

    this.btnAb = document.createElement('button');
    this.btnAb.id = 'btn-ab';
    this.btnAb.type = 'button';
    this.btnAb.className = 'rack-btn rack-btn--alu btn-ab-slot';
    this.btnAb.title = 'Toggle A/B Comparison Slot';
    this.abLed = document.createElement('span');
    this.abLed.className = 'hw-led hw-led--amber is-lit';
    this.abLabel = document.createElement('span');
    this.abLabel.textContent = 'A';
    const abPrefix = document.createElement('span');
    abPrefix.textContent = 'A/B';
    this.btnAb.append(this.abLed, abPrefix, this.abLabel);

    this.btnCopyAb = this.createAluButton('btn-copy-ab', 'A>B', 'Copy active slot to inactive slot');
    this.btnUndo = this.createAluButton('btn-undo', 'UNDO', 'Undo last edit (Ctrl+Z)');
    this.btnRedo = this.createAluButton('btn-redo', 'REDO', 'Redo edit (Ctrl+Shift+Z)');

    this.exportFormatSelect = document.createElement('select');
    this.exportFormatSelect.id = 'export-format';
    this.exportFormatSelect.className = 'rack-select';
    this.exportFormatSelect.setAttribute('aria-label', 'Offline Export Format');
    this.exportFormatSelect.innerHTML = `
      <option value="wav24">WAV 24B</option>
      <option value="wav16">WAV 16B</option>
      <option value="mp3_320">MP3 320</option>
    `;

    this.btnExport = document.createElement('button');
    this.btnExport.id = 'btn-export';
    this.btnExport.type = 'button';
    this.btnExport.className = 'rack-btn rack-btn--dark btn-export';
    this.btnExport.title = 'Offline sample-accurate master export';
    this.exportLabel = document.createElement('span');
    this.exportLabel.textContent = 'EXPORT';
    const progressTrack = document.createElement('div');
    progressTrack.className = 'export-progress-track';
    this.exportProgressFill = document.createElement('div');
    this.exportProgressFill.className = 'export-progress-fill';
    progressTrack.appendChild(this.exportProgressFill);
    this.btnExport.append(this.exportLabel, progressTrack);

    this.btnGlobalBypass = document.createElement('button');
    this.btnGlobalBypass.id = 'btn-global-bypass';
    this.btnGlobalBypass.type = 'button';
    this.btnGlobalBypass.className = 'rack-btn rack-btn--dark btn-global-bypass';
    this.btnGlobalBypass.setAttribute('aria-pressed', 'false');
    this.btnGlobalBypass.title = 'Phase-aligned Global Bypass (96-sample PDC)';
    this.globalBypassLed = document.createElement('span');
    this.globalBypassLed.className = 'hw-led';
    const bypassLbl = document.createElement('span');
    bypassLbl.textContent = 'GLOBAL BYPASS';
    this.btnGlobalBypass.append(this.globalBypassLed, bypassLbl);

    utilityGroup.append(
      this.btnAb,
      this.btnCopyAb,
      this.btnUndo,
      this.btnRedo,
      this.exportFormatSelect,
      this.btnExport,
      this.btnGlobalBypass
    );

    this.element.append(
      brandGroup,
      presetGroup,
      transportGroup,
      utilityGroup,
      this.savePopover
    );

    this.bindEvents();
  }

  private createAluButton(id: string, text: string, title: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.id = id;
    btn.type = 'button';
    btn.className = 'rack-btn rack-btn--alu';
    btn.textContent = text;
    btn.title = title;
    return btn;
  }

  private bindEvents(): void {
    this.presetSelect.addEventListener('change', () => {
      if (this.presetSelect.value) {
        this.store.loadPreset(this.presetSelect.value);
      }
    });

    this.btnPresetPrev.addEventListener('click', () => {
      this.store.prevPreset();
    });

    this.btnPresetNext.addEventListener('click', () => {
      this.store.nextPreset();
    });

    this.btnPresetSave.addEventListener('click', () => {
      const isOpen = this.savePopover.classList.toggle('is-open');
      if (isOpen) {
        const snap = this.store.getSnapshot();
        const userCount = snap.presets.filter((p) => !p.isFactory).length + 1;
        this.saveInput.value = `USER_MASTER_${userCount}`;
        this.saveInput.focus();
        this.saveInput.select();
      }
    });

    const commitSave = () => {
      const name = this.saveInput.value.trim();
      this.store.saveUserPreset(name || undefined);
      this.savePopover.classList.remove('is-open');
    };

    this.btnSaveConfirm.addEventListener('click', commitSave);
    this.btnSaveCancel.addEventListener('click', () => {
      this.savePopover.classList.remove('is-open');
    });
    this.saveInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commitSave();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.savePopover.classList.remove('is-open');
      }
    });

    this.btnLoadFile.addEventListener('click', () => {
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', async () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      this.fileInput.value = '';
      await this.engine.loadAudioFile(file);
    });

    this.btnDemo.addEventListener('click', async () => {
      await this.engine.loadDemo();
    });

    this.btnPlay.addEventListener('click', async () => {
      const t = this.engine.getTransportState();
      if (t.isPlaying) {
        this.engine.pause();
      } else {
        await this.engine.play();
      }
    });

    this.btnStop.addEventListener('click', () => {
      this.engine.stop();
    });

    this.btnLoop.addEventListener('click', () => {
      const t = this.engine.getTransportState();
      this.engine.setLoop(!t.isLooping);
    });

    this.btnAb.addEventListener('click', () => {
      this.store.toggleAB();
    });

    this.btnCopyAb.addEventListener('click', () => {
      this.store.copySlotToOther();
    });

    this.btnUndo.addEventListener('click', () => {
      this.store.undo();
    });

    this.btnRedo.addEventListener('click', () => {
      this.store.redo();
    });

    this.btnExport.addEventListener('click', async () => {
      const format = this.exportFormatSelect.value as ExportFormat;
      this.btnExport.disabled = true;
      this.exportLabel.textContent = '0%';
      this.exportProgressFill.style.width = '0%';

      try {
        const result = await this.engine.exportAudio(format, (p) => {
          const pct = Math.round(Math.min(1, Math.max(0, p)) * 100);
          this.exportLabel.textContent = `${pct}%`;
          this.exportProgressFill.style.width = `${pct}%`;
        });

        (window as unknown as Record<string, unknown>).__LAST_EXPORT__ = {
          ...result,
          timestamp: Date.now()
        };

        const url = URL.createObjectURL(result.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = result.filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } finally {
        this.btnExport.disabled = false;
        this.exportLabel.textContent = 'EXPORT';
        this.exportProgressFill.style.width = '0%';
      }
    });

    this.btnGlobalBypass.addEventListener('click', () => {
      const cur = this.store.getState().globalBypass;
      this.store.setParam('globalBypass', !cur);
    });
  }

  public updateFromStore(snapshot: StoreSnapshot): void {
    const presetKey = snapshot.presets.map((p) => `${p.id}:${p.name}`).join('|');
    if (presetKey !== this.lastPresetKey) {
      this.lastPresetKey = presetKey;
      this.presetSelect.innerHTML = '';
      for (const preset of snapshot.presets) {
        const opt = document.createElement('option');
        opt.value = preset.id;
        opt.textContent = preset.isFactory ? preset.name : `[USER] ${preset.name}`;
        this.presetSelect.appendChild(opt);
      }
    }
    this.presetSelect.value = snapshot.currentPresetId;
    this.vfdPresetName.textContent = snapshot.currentPresetName;
    this.presetEditedFlag.textContent = snapshot.isEdited ? '*EDITED' : '';

    this.abLabel.textContent = snapshot.activeSlot;
    this.btnAb.dataset.slot = snapshot.activeSlot;
    this.abLed.classList.toggle('is-lit', true);
    this.btnCopyAb.textContent = snapshot.activeSlot === 'A' ? 'A>B' : 'B>A';
    this.btnCopyAb.title =
      snapshot.activeSlot === 'A' ? 'Copy Slot A to Slot B' : 'Copy Slot B to Slot A';

    this.btnUndo.disabled = !snapshot.canUndo;
    this.btnRedo.disabled = !snapshot.canRedo;

    const bypassed = snapshot.state.globalBypass;
    this.btnGlobalBypass.setAttribute('aria-pressed', String(bypassed));
    this.btnGlobalBypass.classList.toggle('is-bypassed', bypassed);
    this.globalBypassLed.classList.toggle('is-lit', bypassed);
  }

  public updateTransport(transport: TransportState, trackInfo: AudioTrackInfo | null): void {
    if (trackInfo !== this.lastTrackRef) {
      this.lastTrackRef = trackInfo;
      if (trackInfo) {
        this.scrubber.setPeaks(trackInfo.waveformPeaks, trackInfo.duration);
      }
    }

    this.scrubber.setProgress(transport.currentTime, transport.duration);
    this.vfdTimecode.textContent = `${formatTimecode(transport.currentTime)} / ${formatTimecode(
      transport.duration
    )}`;
    this.vfdTrackName.textContent = transport.trackName;
    this.vfdTrackName.title = transport.trackName;
    this.vfdSampleRate.textContent = formatSampleRate(transport.sampleRate);

    this.playLabel.textContent = transport.isPlaying ? 'PAUSE' : 'PLAY';
    this.playLed.classList.toggle('is-lit', transport.isPlaying);
    this.btnPlay.setAttribute('aria-pressed', String(transport.isPlaying));
    this.btnPlay.classList.toggle('is-depressed', transport.isPlaying);

    this.loopLed.classList.toggle('is-lit', transport.isLooping);
    this.btnLoop.setAttribute('aria-pressed', String(transport.isLooping));

    if (transport.isExporting) {
      const pct = Math.round(Math.min(1, Math.max(0, transport.exportProgress)) * 100);
      this.exportLabel.textContent = `${pct}%`;
      this.exportProgressFill.style.width = `${pct}%`;
    }
  }
}
