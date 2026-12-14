import { IMasterSpaceEngine } from '../core/audioEngineTypes';
import { StateStore } from '../core/stateStore';
import { GlobalBar } from './panels/GlobalBar';
import { ModuleWorkspace } from './panels/ModuleWorkspace';
import { OutputPanel } from './panels/OutputPanel';
import { SignalFlowBar } from './panels/SignalFlowBar';

const NATIVE_WIDTH = 1440;
const NATIVE_HEIGHT = 760;

export class RackApp {
  private readonly root: HTMLElement;
  private readonly store: StateStore;
  private readonly engine: IMasterSpaceEngine;

  private readonly viewport: HTMLDivElement;
  private readonly chassis: HTMLElement;

  private readonly globalBar: GlobalBar;
  private readonly signalFlowBar: SignalFlowBar;
  private readonly moduleWorkspace: ModuleWorkspace;
  private readonly outputPanel: OutputPanel;

  private readonly unsubscribeStore: () => void;
  private readonly unsubscribeTransport: () => void;
  private readonly unsubscribeMeters: () => void;
  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private dragDepth = 0;
  private latestSampleRate = 44100;

  private readonly onWindowKeyDown: (e: KeyboardEvent) => void;
  private readonly onWindowResize: () => void;

  constructor(root: HTMLElement, store: StateStore, engine: IMasterSpaceEngine) {
    this.root = root;
    this.store = store;
    this.engine = engine;

    this.viewport = document.createElement('div');
    this.viewport.className = 'rack-viewport';

    this.chassis = document.createElement('main');
    this.chassis.className = 'rack-chassis';
    this.chassis.setAttribute('aria-label', 'MASTER / SPACE 3U Studio Rack Processor');

    const leftWalnut = this.createWalnutSide('left');
    const rightWalnut = this.createWalnutSide('right');

    const faceplate = document.createElement('div');
    faceplate.className = 'rack-faceplate';

    this.globalBar = new GlobalBar(this.store, this.engine);
    this.signalFlowBar = new SignalFlowBar(this.store);
    this.moduleWorkspace = new ModuleWorkspace(this.store);
    this.outputPanel = new OutputPanel(this.store, this.engine);

    const rackBody = document.createElement('div');
    rackBody.className = 'rack-body';

    const mainCol = document.createElement('div');
    mainCol.className = 'rack-main-col';
    mainCol.append(this.signalFlowBar.element, this.moduleWorkspace.element);

    rackBody.append(mainCol, this.outputPanel.element);
    faceplate.append(this.globalBar.element, rackBody);

    this.chassis.append(leftWalnut, faceplate, rightWalnut);
    this.viewport.appendChild(this.chassis);

    this.root.innerHTML = '';
    this.root.appendChild(this.viewport);

    // Responsive 1440 x 760 proportional scaling
    this.updateScale();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updateScale());
      this.resizeObserver.observe(this.viewport);
    }
    this.onWindowResize = () => this.updateScale();
    window.addEventListener('resize', this.onWindowResize);

    // Drag & Drop Audio Files onto Rack Chassis
    this.bindDragAndDrop();

    // Global Keyboard Shortcuts
    this.onWindowKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
    window.addEventListener('keydown', this.onWindowKeyDown);

    // StateStore Subscription (note: MasterSpaceEngine subscribes independently)
    this.unsubscribeStore = this.store.subscribe((snapshot) => {
      this.globalBar.updateFromStore(snapshot);
      this.signalFlowBar.updateFromStore(snapshot);
      this.moduleWorkspace.updateFromStore(snapshot);
      this.outputPanel.updateFromStore(snapshot);
    });

    // Transport Subscription
    this.unsubscribeTransport = this.engine.subscribeTransport((transport) => {
      this.latestSampleRate = transport.sampleRate || 44100;
      this.globalBar.updateTransport(transport, this.engine.getTrackInfo());
    });

    // Initial sync in case engine.initDemo() completed before RackApp construction
    const initTransport = this.engine.getTransportState();
    this.latestSampleRate = initTransport.sampleRate || 44100;
    this.globalBar.updateTransport(initTransport, this.engine.getTrackInfo());

    // 60 FPS Meter Render Loop
    this.unsubscribeMeters = this.engine.subscribeMeters(() => {
      // Driven seamlessly via rAF tick below
    });
    this.startMeterLoop();
  }

  private createWalnutSide(side: 'left' | 'right'): HTMLDivElement {
    const el = document.createElement('div');
    el.className = `walnut-side walnut-${side}`;
    el.setAttribute('aria-hidden', 'true');

    for (let i = 0; i < 2; i++) {
      const slot = document.createElement('div');
      slot.className = 'rack-ear-slot';
      const screw = document.createElement('div');
      screw.className = 'rack-screw';
      slot.appendChild(screw);
      el.appendChild(slot);
    }

    return el;
  }

  private updateScale(): void {
    const vw = this.viewport.clientWidth || window.innerWidth;
    const vh = this.viewport.clientHeight || window.innerHeight;
    if (vw <= 0 || vh <= 0) return;

    const rawScale = Math.min(vw / NATIVE_WIDTH, vh / NATIVE_HEIGHT);
    const scale = Math.abs(rawScale - 1) < 0.002 ? 1 : Math.max(0.3, rawScale);

    this.chassis.style.transform = scale === 1 ? 'none' : `scale(${scale.toFixed(5)})`;
  }

  private bindDragAndDrop(): void {
    const hasFiles = (e: DragEvent): boolean => {
      const types = e.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes('Files'));
    };

    this.chassis.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dragDepth++;
      this.chassis.classList.add('is-drag-over');
    });

    this.chassis.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    });

    this.chassis.addEventListener('dragleave', () => {
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) {
        this.chassis.classList.remove('is-drag-over');
      }
    });

    this.chassis.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.dragDepth = 0;
      this.chassis.classList.remove('is-drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      await this.engine.loadAudioFile(file);
    });
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable
      ) {
        return;
      }
    }

    if (e.code === 'Space') {
      // Allow focused buttons/flow-nodes to handle Space natively if they are buttons
      if (target && (target.tagName === 'BUTTON' || target.getAttribute('role') === 'button')) {
        return;
      }
      e.preventDefault();
      const t = this.engine.getTransportState();
      if (t.isPlaying) {
        this.engine.pause();
      } else {
        void this.engine.play();
      }
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;

    const key = e.key.toLowerCase();
    if (key === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        this.store.redo();
      } else {
        this.store.undo();
      }
    } else if (key === 'y') {
      e.preventDefault();
      this.store.redo();
    }
  }

  private startMeterLoop(): void {
    const renderFrame = () => {
      const meters = this.engine.getMeterSnapshot();
      this.outputPanel.updateMeters(meters);
      this.moduleWorkspace.updateMeters(meters, this.latestSampleRate);
      this.rafId = requestAnimationFrame(renderFrame);
    };
    this.rafId = requestAnimationFrame(renderFrame);
  }

  public dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unsubscribeStore();
    this.unsubscribeTransport();
    this.unsubscribeMeters();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.onWindowResize);
    window.removeEventListener('keydown', this.onWindowKeyDown);
    this.moduleWorkspace.dispose();
  }
}
