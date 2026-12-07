/**
 * Live Weather Radar basemap guard.
 *
 * CARTO's anonymous basemap (basemaps.cartocdn.com) now answers EVERY client with an HTTP 200
 * "API KEY REQUIRED / carto.com/basemaps/apikey" placeholder image, so the radar map was blank on
 * iPhone TestFlight 1.0.167 (23) while Android, already switched to Esri on 2026-10-12, worked.
 *
 * These tests run the REAL radar HTML generators from index.tsx (home radar) and route.tsx (route
 * radar), extracted from the source files and executed with a mocked Platform, and assert that every
 * native platform gets the Esri base layer AND the Esri labels layer and never CARTO.
 */
import * as fs from 'fs';
import * as path from 'path';

const ts = require('typescript');
const APP = path.resolve(__dirname, '../app');

type Gen = { file: string; start: RegExp; end: RegExp; args: unknown[] };
const GENERATORS: Record<string, Gen> = {
  'home radar (index.tsx)': {
    file: 'index.tsx',
    start: /^  const generateRadarMapHtml = \(\): string => \{/,
    end: /^  \};/,
    args: [],
  },
  'route radar (route.tsx)': {
    file: 'route.tsx',
    start: /^const generateRadarMapHtml = \(centerLat: number, centerLon: number\): string => \{/,
    end: /^\};/,
    args: [39.5, -98.0],
  },
};

function radarHtml(gen: Gen, os: string): string {
  const lines = fs.readFileSync(path.join(APP, gen.file), 'utf8').split('\n');
  const s = lines.findIndex((l) => gen.start.test(l));
  let e = -1;
  for (let i = s + 1; i < lines.length; i += 1) {
    if (gen.end.test(lines[i])) { e = i; break; }
  }
  if (s < 0 || e < 0) {
    throw new Error(`generateRadarMapHtml not found in ${gen.file}; update the markers in radarBasemap.test.ts`);
  }
  const fn = lines.slice(s, e + 1).join('\n').replace(/^\s*const generateRadarMapHtml = /, '').replace(/;\s*$/, '');
  const js = ts.transpileModule(`const fn = ${fn};\nmodule.exports = fn;`, {
    compilerOptions: { target: 'ES2019', module: 'CommonJS' },
  }).outputText;
  const mod: { exports: any } = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'Platform', js)(mod, mod.exports, { OS: os });
  return mod.exports(...gen.args);
}

const ESRI_BASE = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const ESRI_LABELS = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}';

describe.each(Object.entries(GENERATORS))('%s', (_name, gen) => {
  describe.each(['ios', 'android'])('on %s', (os) => {
    const html = radarHtml(gen, os);

    it('never requests CARTO tiles (they return an "API KEY REQUIRED" placeholder)', () => {
      expect(html).not.toMatch(/cartocdn\.com/i);
      expect(html).not.toMatch(/basemaps\.cartocdn/i);
    });

    it('loads the Esri base layer', () => {
      expect(html).toContain(`L.tileLayer('${ESRI_BASE}'`);
    });

    it('loads the Esri labels/boundaries layer above the radar overlay (zIndex 650 > radar 50)', () => {
      const labels = html.indexOf(`L.tileLayer('${ESRI_LABELS}'`);
      expect(labels).toBeGreaterThan(-1);
      expect(html.slice(labels, labels + 300)).toMatch(/zIndex:\s*650/);
      expect(html).toMatch(/zIndex:\s*50\b/); // the precipitation layer it must stay above
    });

    it('still renders the weather overlays (RainViewer radar + NWS warnings) and caps the radar native zoom', () => {
      expect(html).toContain('api.rainviewer.com');
      expect(html).toContain('mesonet.agron.iastate.edu');
      expect(html).toMatch(/maxNativeZoom:\s*8/);
    });
  });

  it('iPhone and Android get exactly the same map page (no platform-specific basemap drift)', () => {
    expect(radarHtml(gen, 'ios')).toBe(radarHtml(gen, 'android'));
  });
});

describe('screens that can still reach CARTO', () => {
  const listFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === '__tests__' ? [] : listFiles(full);
      return /\.(ts|tsx)$/.test(e.name) ? [full] : [];
    });
  const sources = listFiles(path.resolve(__dirname, '../app')).concat(listFiles(path.resolve(__dirname, '../lib')));

  it('only the unreachable radar-map.tsx may still select CARTO for native platforms', () => {
    const offenders = sources
      .filter((f) => /cartocdn/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(path.resolve(__dirname, '..'), f))
      .filter((f) => f !== path.join('app', 'index.tsx') && f !== path.join('app', 'route.tsx'));
    // index.tsx / route.tsx are covered by the behavioral tests above (CARTO is web-only there).
    // radar-map.tsx is a registered route that no screen navigates to (checked below). If it ever
    // becomes reachable, switch its native basemap to Esri like the other two and drop it from here.
    expect(offenders).toEqual([path.join('app', 'radar-map.tsx')]);
  });

  it('nothing navigates to the radar-map screen, which is why it is exempt', () => {
    const navigates = sources
      .filter((f) => !/_layout\.tsx$/.test(f))
      .filter((f) => /(push|replace|navigate)\(\s*[^)]*radar-map|href=["'{`]\/?radar-map/.test(fs.readFileSync(f, 'utf8')));
    expect(navigates.map((f) => path.basename(f))).toEqual([]);
  });
});
