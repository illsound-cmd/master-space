import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const distDir = path.join(projectRoot, 'dist');
const assetsDir = path.join(distDir, 'assets');
const workletsDir = path.join(distDir, 'worklets');

const WORKLET_FILES = [
  'worklets/eq-processor.js',
  'worklets/comp-processor.js',
  'worklets/crush-processor.js',
  'worklets/space-processor.js',
  'worklets/pdc-sum-processor.js',
  'worklets/limiter-processor.js',
  'worklets/output-meter-processor.js'
];

function findSingleAsset(dir, prefix, ext) {
  const matches = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && name.endsWith(ext));
  if (matches.length !== 1) {
    throw new Error(`Expected exactly 1 ${prefix}*${ext} asset in ${dir}, found ${matches.length}`);
  }
  return path.join(dir, matches[0]);
}

function inlineLatinFontsInCss(rawCss) {
  const keptFonts = [];
  const strippedCss = rawCss.replace(/@font-face\{[^}]*\}/g, (block) => {
    const latinWoff2Match = block.match(
      /url\(\.\/((?:barlow-condensed|inter|jetbrains-mono)-latin-\d+-normal-[^)]+\.woff2)\)/
    );
    if (!latinWoff2Match) {
      return '';
    }
    const fontFilename = latinWoff2Match[1];
    const fontPath = path.join(assetsDir, fontFilename);
    if (!fs.existsSync(fontPath)) {
      throw new Error(`Missing bundled Latin woff2 font file: ${fontPath}`);
    }
    const b64 = fs.readFileSync(fontPath).toString('base64');
    keptFonts.push(fontFilename);
    const updatedBlock = block.replace(
      /src:[^;}]+/,
      `src:url(data:font/woff2;base64,${b64}) format("woff2")`
    );
    return updatedBlock;
  });

  if (keptFonts.length !== 9) {
    throw new Error(
      `Expected 9 Latin .woff2 @font-face rules, found ${keptFonts.length}: ${keptFonts.join(', ')}`
    );
  }
  return { css: strippedCss, keptFonts };
}

function buildStandaloneHtml() {
  const distHtmlPath = path.join(distDir, 'index.html');
  const distHtml = fs.readFileSync(distHtmlPath, 'utf8');
  const cssPath = findSingleAsset(assetsDir, 'index-', '.css');
  const jsPath = findSingleAsset(assetsDir, 'index-', '.js');

  const rawCss = fs.readFileSync(cssPath, 'utf8');
  const rawJs = fs.readFileSync(jsPath, 'utf8');
  const { css: inlinedCss, keptFonts } = inlineLatinFontsInCss(rawCss);

  // Build inline AudioWorklet data URIs (data:application/javascript;base64,... works on both file:// and sandboxed iframes)
  const inlineWorklets = {};
  for (const relPath of WORKLET_FILES) {
    const filename = path.basename(relPath);
    const workletPath = path.join(workletsDir, filename);
    if (!fs.existsSync(workletPath)) {
      throw new Error(`Missing built worklet file: ${workletPath}`);
    }
    const workletSource = fs.readFileSync(workletPath, 'utf8');
    const b64 = Buffer.from(workletSource, 'utf8').toString('base64');
    inlineWorklets[relPath] = `data:application/javascript;base64,${b64}`;
  }

  // Extract head metadata (title, icon, description) cleanly from built index.html
  const titleMatch = distHtml.match(/<title>[\s\S]*?<\/title>/i);
  const iconMatch = distHtml.match(/<link[^>]*rel="icon"[\s\S]*?\/>/i);
  const descMatch = distHtml.match(/<meta[^>]*name="description"[\s\S]*?\/>/i);

  const safeCss = inlinedCss.replace(/<\/style/gi, '<\\/style');
  const workletsInitJs = `window.__MASTER_SPACE_INLINE_WORKLETS__=${JSON.stringify(inlineWorklets)};`;
  const safeAppJs = rawJs.replace(/<\/script/gi, '<\\/script');

  const standaloneHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    ${titleMatch ? titleMatch[0] : '<title>MASTER / SPACE — 3U Studio Rack Mastering Processor</title>'}
    ${iconMatch ? iconMatch[0] : ''}
    ${descMatch ? descMatch[0] : ''}
    <style>${safeCss}</style>
  </head>
  <body>
    <div id="app"></div>
    <script>${workletsInitJs}</script>
    <script>${safeAppJs}</script>
  </body>
</html>
`;

  const standaloneOut = path.join(projectRoot, 'MASTER_SPACE.html');
  const docsDir = path.join(projectRoot, 'docs');
  const docsOut = path.join(docsDir, 'index.html');

  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(standaloneOut, standaloneHtml, 'utf8');
  fs.writeFileSync(docsOut, standaloneHtml, 'utf8');

  const sizeKb = (Buffer.byteLength(standaloneHtml, 'utf8') / 1024).toFixed(1);
  console.log(
    `Built standalone bundle (${sizeKb} KB, ${keptFonts.length} Latin .woff2 fonts, ${WORKLET_FILES.length} inline worklets):`
  );
  console.log(`  - ${standaloneOut}`);
  console.log(`  - ${docsOut}`);
}

buildStandaloneHtml();
