import { MasterSpaceState, ModuleId } from '../../core/parameterSchema';
import { StateStore, StoreSnapshot } from '../../core/stateStore';

interface FlowNodeDef {
  id: ModuleId;
  title: string;
  subtitle: string;
  bypassKey: keyof Pick<
    MasterSpaceState,
    'eqBypass' | 'compBypass' | 'crushBypass' | 'spaceBypass' | 'limitBypass'
  >;
  isParallel?: boolean;
}

const FLOW_NODES: FlowNodeDef[] = [
  { id: 'eq', title: '1. EQ', subtitle: '5-BAND / DYN', bypassKey: 'eqBypass' },
  { id: 'comp', title: '2. COMP', subtitle: 'GLUE BUS', bypassKey: 'compBypass' },
  {
    id: 'crush',
    title: '3. CRUSH',
    subtitle: 'PAR MULTIBAND',
    bypassKey: 'crushBypass',
    isParallel: true
  },
  {
    id: 'space',
    title: '4. SPACE',
    subtitle: 'PAR REVERB',
    bypassKey: 'spaceBypass',
    isParallel: true
  },
  { id: 'limit', title: '5. LIMIT', subtitle: 'TRUE-PEAK', bypassKey: 'limitBypass' }
];

interface NodeRefs {
  def: FlowNodeDef;
  nodeEl: HTMLDivElement;
  bypassBtn: HTMLButtonElement;
  led: HTMLSpanElement;
  statusText: HTMLSpanElement;
}

export class SignalFlowBar {
  public readonly element: HTMLElement;
  private readonly store: StateStore;
  private readonly nodeRefs = new Map<ModuleId, NodeRefs>();

  constructor(store: StateStore) {
    this.store = store;

    this.element = document.createElement('nav');
    this.element.className = 'signal-flow-bar';
    this.element.setAttribute('aria-label', 'Mastering Signal Flow Routing');

    const inputTerm = this.createTerminal('INPUT');
    const arrow1 = this.createArrow();
    const eqNode = this.createNode(FLOW_NODES[0]);
    const arrow2 = this.createArrow();
    const compNode = this.createNode(FLOW_NODES[1]);
    const arrow3 = this.createArrow('DRY + PAR');

    const parGroup = document.createElement('div');
    parGroup.className = 'flow-parallel-group';
    const parTag = document.createElement('span');
    parTag.className = 'flow-parallel-tag';
    parTag.textContent = 'PARALLEL 0dB POST-COMP';
    const crushNode = this.createNode(FLOW_NODES[2]);
    const spaceNode = this.createNode(FLOW_NODES[3]);
    parGroup.append(parTag, crushNode, spaceNode);

    const arrow4 = this.createArrow();
    const sumTerm = this.createTerminal('SUM', 'flow-terminal--sum');
    sumTerm.title = 'Phase-Aligned PDC Creative Sum (Pre-Limiter)';
    const arrow5 = this.createArrow();
    const limitNode = this.createNode(FLOW_NODES[4]);
    const arrow6 = this.createArrow();
    const outputTerm = this.createTerminal('OUTPUT');

    this.element.append(
      inputTerm,
      arrow1,
      eqNode,
      arrow2,
      compNode,
      arrow3,
      parGroup,
      arrow4,
      sumTerm,
      arrow5,
      limitNode,
      arrow6,
      outputTerm
    );
  }

  private createTerminal(label: string, extraClass = ''): HTMLDivElement {
    const el = document.createElement('div');
    el.className = `flow-terminal ${extraClass}`.trim();
    el.textContent = label;
    return el;
  }

  private createArrow(titleText = ''): HTMLSpanElement {
    const el = document.createElement('span');
    el.className = 'flow-arrow';
    el.textContent = '→';
    if (titleText) el.title = titleText;
    return el;
  }

  private createNode(def: FlowNodeDef): HTMLDivElement {
    const nodeEl = document.createElement('div');
    nodeEl.id = `node-${def.id}`;
    nodeEl.className = 'flow-node';
    nodeEl.dataset.module = def.id;
    nodeEl.setAttribute('role', 'button');
    nodeEl.tabIndex = 0;
    nodeEl.setAttribute('aria-label', `Focus ${def.title} module`);

    const info = document.createElement('div');
    info.className = 'flow-node-info';

    const title = document.createElement('span');
    title.className = 'flow-node-title';
    title.textContent = def.title;

    const sub = document.createElement('span');
    sub.className = 'flow-node-sub';
    sub.textContent = def.subtitle;

    info.append(title, sub);

    const bypassBtn = document.createElement('button');
    bypassBtn.id = `bypass-${def.id}`;
    bypassBtn.type = 'button';
    bypassBtn.className = 'flow-bypass-btn';
    bypassBtn.title = def.isParallel
      ? `Mute / Enable ${def.title} parallel return`
      : `Bypass / Enable ${def.title}`;

    const led = document.createElement('span');
    led.className = 'hw-led is-lit';

    const statusText = document.createElement('span');
    statusText.textContent = 'ON';

    bypassBtn.append(led, statusText);
    nodeEl.append(info, bypassBtn);

    nodeEl.addEventListener('click', () => {
      this.store.setFocusedModule(def.id);
    });

    nodeEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.store.setFocusedModule(def.id);
      }
    });

    bypassBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cur = this.store.getState()[def.bypassKey];
      this.store.setParam(def.bypassKey, !cur);
    });

    this.nodeRefs.set(def.id, {
      def,
      nodeEl,
      bypassBtn,
      led,
      statusText
    });

    return nodeEl;
  }

  public updateFromStore(snapshot: StoreSnapshot): void {
    const { state, focusedModule } = snapshot;

    for (const [id, refs] of this.nodeRefs) {
      const isFocused = focusedModule === id;
      const isBypassed = state[refs.def.bypassKey];
      const isActive = !isBypassed;

      refs.nodeEl.classList.toggle('is-focused', isFocused);
      refs.nodeEl.classList.toggle('is-bypassed', isBypassed);
      refs.nodeEl.dataset.bypassed = String(isBypassed);

      refs.bypassBtn.classList.toggle('is-bypassed', isBypassed);
      refs.bypassBtn.setAttribute('aria-pressed', String(isActive));
      refs.bypassBtn.setAttribute(
        'aria-label',
        `${refs.def.title} ${isActive ? 'Enabled' : refs.def.isParallel ? 'Muted' : 'Bypassed'}`
      );
      refs.led.classList.toggle('is-lit', isActive);
      refs.statusText.textContent = isActive ? 'ON' : refs.def.isParallel ? 'MUTE' : 'BYP';
    }
  }
}
