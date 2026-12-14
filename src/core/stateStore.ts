import {
  MasterSpaceState,
  ModuleId,
  NumericParamId,
  PARAM_SPECS,
  ParamKey,
  PresetDefinition,
  clampParam,
  createDefaultState,
  isNumericParam,
  statesEqual
} from './parameterSchema';

export interface StoreSnapshot {
  state: MasterSpaceState;
  activeSlot: 'A' | 'B';
  focusedModule: ModuleId;
  presets: PresetDefinition[];
  currentPresetId: string;
  currentPresetName: string;
  isEdited: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export type StoreListener = (snapshot: StoreSnapshot) => void;

const STORAGE_KEY = 'master_space_user_presets_v1';
const MAX_UNDO_HISTORY = 100;

function cloneState(s: MasterSpaceState): MasterSpaceState {
  return { ...s };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !('localStorage' in window)) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function loadSavedUserPresets(): PresetDefinition[] {
  try {
    const storage = getSafeStorage();
    if (!storage) return [];
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string' && item.state)
      .map((item) => ({
        id: item.id,
        name: item.name,
        description: typeof item.description === 'string' ? item.description : 'User Preset',
        isFactory: false,
        state: sanitizeState(item.state)
      }));
  } catch {
    return [];
  }
}

function persistUserPresets(presets: PresetDefinition[]): void {
  try {
    const storage = getSafeStorage();
    if (!storage) return;
    const userOnly = presets.filter((p) => !p.isFactory);
    storage.setItem(STORAGE_KEY, JSON.stringify(userOnly));
  } catch {
    // Ignore storage quota / sandbox origin errors
  }
}

function sanitizeState(raw: Partial<MasterSpaceState>): MasterSpaceState {
  const base = createDefaultState();
  const keys = Object.keys(base) as ParamKey[];
  for (const key of keys) {
    const val = raw[key];
    if (val === undefined) continue;
    if (isNumericParam(key) && typeof val === 'number' && Number.isFinite(val)) {
      (base[key] as number) = clampParam(key, val);
    } else if (typeof val === typeof base[key]) {
      if (key === 'spaceMode' && val !== 'cathedral' && val !== 'tunnel') continue;
      if (key === 'limitOversampling' && val !== 1 && val !== 2 && val !== 4) continue;
      (base as unknown as Record<string, unknown>)[key] = val;
    }
  }
  return base;
}

export class StateStore {
  private slotA: MasterSpaceState;
  private slotB: MasterSpaceState;
  private activeSlot: 'A' | 'B' = 'A';
  private focusedModule: ModuleId = 'eq';

  private undoStackA: MasterSpaceState[] = [];
  private redoStackA: MasterSpaceState[] = [];
  private undoStackB: MasterSpaceState[] = [];
  private redoStackB: MasterSpaceState[] = [];

  private gestureActive = false;
  private gestureStartSnapshot: MasterSpaceState | null = null;

  private presets: PresetDefinition[];
  private currentPresetId: string;
  private isEdited = false;

  private listeners = new Set<StoreListener>();

  constructor(factoryPresets: PresetDefinition[]) {
    const initialPresets =
      factoryPresets.length > 0
        ? factoryPresets.map((p) => ({ ...p, state: sanitizeState(p.state) }))
        : [
            {
              id: '01_CATHEDRAL_CRISPY_MASTER',
              name: '01_CATHEDRAL_CRISPY_MASTER',
              description: 'Default Boom-Bap Master',
              isFactory: true,
              state: createDefaultState()
            }
          ];
    const userPresets = loadSavedUserPresets();
    this.presets = [...initialPresets, ...userPresets];
    this.currentPresetId = this.presets[0].id;
    this.slotA = cloneState(this.presets[0].state);
    this.slotB = cloneState(this.presets[0].state);
  }

  public getState(): MasterSpaceState {
    return cloneState(this.activeSlot === 'A' ? this.slotA : this.slotB);
  }

  public getSnapshot(): StoreSnapshot {
    const preset = this.presets.find((p) => p.id === this.currentPresetId) ?? this.presets[0];
    const undoStack = this.activeSlot === 'A' ? this.undoStackA : this.undoStackB;
    const redoStack = this.activeSlot === 'A' ? this.redoStackA : this.redoStackB;
    return {
      state: this.getState(),
      activeSlot: this.activeSlot,
      focusedModule: this.focusedModule,
      presets: this.presets.map((p) => ({ ...p, state: cloneState(p.state) })),
      currentPresetId: preset.id,
      currentPresetName: preset.name,
      isEdited: this.isEdited,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0
    };
  }

  public subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public beginGesture(): void {
    if (this.gestureActive) return;
    this.gestureActive = true;
    this.gestureStartSnapshot = this.getState();
  }

  public endGesture(): void {
    if (!this.gestureActive) return;
    this.gestureActive = false;
    const start = this.gestureStartSnapshot;
    this.gestureStartSnapshot = null;
    if (start && !statesEqual(start, this.getCurrentSlotRef())) {
      this.pushUndo(start);
    }
  }

  public setParam<K extends ParamKey>(key: K, value: MasterSpaceState[K]): void {
    const current = this.getCurrentSlotRef();
    const nextValue = isNumericParam(key) ? clampParam(key, value as number) : value;
    if (current[key] === nextValue) return;

    if (!this.gestureActive) {
      this.pushUndo(cloneState(current));
    }

    const updated = { ...current, [key]: nextValue };
    // Enforce crossover ordering safety
    if (key === 'crushLoXover' && updated.crushLoXover >= updated.crushHiXover - 200) {
      updated.crushLoXover = clampParam('crushLoXover', updated.crushHiXover - 200);
    }
    if (key === 'crushHiXover' && updated.crushHiXover <= updated.crushLoXover + 200) {
      updated.crushHiXover = clampParam('crushHiXover', updated.crushLoXover + 200);
    }

    this.setCurrentSlotRef(updated);
    this.recomputeEdited();
    this.emit();
  }

  public setParams(partial: Partial<MasterSpaceState>): void {
    const current = this.getCurrentSlotRef();
    const next = sanitizeState({ ...current, ...partial });
    if (statesEqual(current, next)) return;

    if (!this.gestureActive) {
      this.pushUndo(cloneState(current));
    }

    this.setCurrentSlotRef(next);
    this.recomputeEdited();
    this.emit();
  }

  public resetParam(id: NumericParamId): void {
    this.setParam(id, PARAM_SPECS[id].defaultValue);
  }

  public undo(): boolean {
    this.gestureActive = false;
    this.gestureStartSnapshot = null;
    const undoStack = this.activeSlot === 'A' ? this.undoStackA : this.undoStackB;
    const redoStack = this.activeSlot === 'A' ? this.redoStackA : this.redoStackB;
    const prev = undoStack.pop();
    if (!prev) return false;
    redoStack.push(cloneState(this.getCurrentSlotRef()));
    this.setCurrentSlotRef(prev);
    this.recomputeEdited();
    this.emit();
    return true;
  }

  public redo(): boolean {
    this.gestureActive = false;
    this.gestureStartSnapshot = null;
    const undoStack = this.activeSlot === 'A' ? this.undoStackA : this.undoStackB;
    const redoStack = this.activeSlot === 'A' ? this.redoStackA : this.redoStackB;
    const next = redoStack.pop();
    if (!next) return false;
    undoStack.push(cloneState(this.getCurrentSlotRef()));
    this.setCurrentSlotRef(next);
    this.recomputeEdited();
    this.emit();
    return true;
  }

  public canUndo(): boolean {
    return (this.activeSlot === 'A' ? this.undoStackA : this.undoStackB).length > 0;
  }

  public canRedo(): boolean {
    return (this.activeSlot === 'A' ? this.redoStackA : this.redoStackB).length > 0;
  }

  public toggleAB(): 'A' | 'B' {
    this.endGesture();
    this.activeSlot = this.activeSlot === 'A' ? 'B' : 'A';
    this.recomputeEdited();
    this.emit();
    return this.activeSlot;
  }

  public copySlotToOther(): void {
    this.endGesture();
    if (this.activeSlot === 'A') {
      this.slotB = cloneState(this.slotA);
    } else {
      this.slotA = cloneState(this.slotB);
    }
    this.emit();
  }

  public setFocusedModule(moduleId: ModuleId): void {
    if (this.focusedModule === moduleId) return;
    this.focusedModule = moduleId;
    this.emit();
  }

  public loadPreset(id: string): boolean {
    const preset = this.presets.find((p) => p.id === id);
    if (!preset) return false;
    this.endGesture();
    const current = this.getCurrentSlotRef();
    if (!statesEqual(current, preset.state)) {
      this.pushUndo(cloneState(current));
    }
    this.setCurrentSlotRef(cloneState(preset.state));
    this.currentPresetId = preset.id;
    this.isEdited = false;
    this.emit();
    return true;
  }

  public prevPreset(): PresetDefinition {
    const idx = this.presets.findIndex((p) => p.id === this.currentPresetId);
    const nextIdx = (idx - 1 + this.presets.length) % this.presets.length;
    this.loadPreset(this.presets[nextIdx].id);
    return this.presets[nextIdx];
  }

  public nextPreset(): PresetDefinition {
    const idx = this.presets.findIndex((p) => p.id === this.currentPresetId);
    const nextIdx = (idx + 1) % this.presets.length;
    this.loadPreset(this.presets[nextIdx].id);
    return this.presets[nextIdx];
  }

  public saveUserPreset(customName?: string): PresetDefinition {
    this.endGesture();
    const activeState = this.getState();
    const userCount = this.presets.filter((p) => !p.isFactory).length;
    const indexStr = String(this.presets.length + 1).padStart(2, '0');
    const cleanName = (customName ?? `${indexStr}_USER_MASTER_${userCount + 1}`)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_\-\s]/g, '')
      .replace(/\s+/g, '_')
      .slice(0, 32);

    const finalName = cleanName || `${indexStr}_USER_MASTER`;
    const existingIdx = this.presets.findIndex((p) => !p.isFactory && p.name === finalName);

    let saved: PresetDefinition;
    if (existingIdx >= 0) {
      saved = {
        ...this.presets[existingIdx],
        state: activeState
      };
      this.presets[existingIdx] = saved;
    } else {
      saved = {
        id: `user_${Date.now()}_${userCount + 1}`,
        name: finalName,
        description: 'User saved mastering preset',
        isFactory: false,
        state: activeState
      };
      this.presets.push(saved);
    }

    this.currentPresetId = saved.id;
    this.isEdited = false;
    persistUserPresets(this.presets);
    this.emit();
    return saved;
  }

  private getCurrentSlotRef(): MasterSpaceState {
    return this.activeSlot === 'A' ? this.slotA : this.slotB;
  }

  private setCurrentSlotRef(state: MasterSpaceState): void {
    if (this.activeSlot === 'A') {
      this.slotA = state;
    } else {
      this.slotB = state;
    }
  }

  private pushUndo(snapshot: MasterSpaceState): void {
    const undoStack = this.activeSlot === 'A' ? this.undoStackA : this.undoStackB;
    const redoStack = this.activeSlot === 'A' ? this.redoStackA : this.redoStackB;
    undoStack.push(snapshot);
    if (undoStack.length > MAX_UNDO_HISTORY) {
      undoStack.shift();
    }
    redoStack.length = 0;
  }

  private recomputeEdited(): void {
    const preset = this.presets.find((p) => p.id === this.currentPresetId);
    this.isEdited = preset ? !statesEqual(this.getCurrentSlotRef(), preset.state) : true;
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
