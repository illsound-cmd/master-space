import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';

import './styles/tokens.css';
import './styles/rack.css';

import { MasterSpaceEngine } from './audio/masterSpaceEngine';
import { StateStore } from './core/stateStore';
import { FACTORY_PRESETS } from './presets/factoryPresets';
import { RackApp } from './ui/RackApp';

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) {
    throw new Error('Root mount element #app not found.');
  }

  const store = new StateStore(FACTORY_PRESETS);
  const engine = new MasterSpaceEngine(store);
  const app = new RackApp(root, store, engine);

  void engine.initDemo().catch((err) => {
    console.error('Failed to initialize demo loop:', err);
  });

  window.addEventListener('beforeunload', () => {
    app.dispose();
    void engine.dispose();
  });
}

bootstrap();
