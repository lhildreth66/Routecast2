/**
 * Static regression guard for edge-to-edge safe areas and touch targets. Navigation headers are
 * hidden app-wide, so every screen draws its own header/Back control and must keep clear of the
 * status bar / Dynamic Island and the system navigation bar.
 */
const fs = require('fs');
const path = require('path');

const APP = path.resolve(__dirname, '../app');

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: any) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : walk(full);
    return e.name.endsWith('.tsx') ? [full] : [];
  });
}

const files: string[] = walk(APP);
const rel = (f: string) => path.relative(APP, f);

/** Returns the opening tag text starting at `start` (handles {...} containing '>' such as arrow functions). */
function openingTag(src: string, start: number): string {
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    else if (c === '>' && depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

/** The body of `  name: { ... }` inside StyleSheet.create, written on one line or several. */
function styleBlock(src: string, name: string): string {
  const oneLine = src.match(new RegExp(`\\n\\s{2}${name}:\\s*\\{([^\\n]*)\\},?\\s*\\n`));
  if (oneLine) return oneLine[1];
  const multi = src.match(new RegExp(`\\n\\s{2}${name}:\\s*\\{\\s*\\n([\\s\\S]*?)\\n\\s{2}\\}`));
  return multi ? multi[1] : '';
}

// A >=44pt target: an explicit minimum, or >=10pt padding around the >=24pt icon/text (10*2 + 24 = 44).
const BIG = /MIN_TOUCH_TARGET|minHeight:\s*(4[4-9]|[5-9]\d)|(^|[\s,{])height:\s*(4[4-9]|[5-9]\d)\b|padding(Vertical)?:\s*(1\d|[2-9]\d)\b/;

describe('safe-area and touch-target regression guard', () => {
  it('finds the screens', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('never uses the deprecated react-native SafeAreaView (a no-op on Android edge-to-edge)', () => {
    const offenders = files.filter((f) => {
      const src = fs.readFileSync(f, 'utf8');
      const imp = src.match(/import\s*\{([^}]*)\}\s*from\s*'react-native';/g) || [];
      return imp.some((i: string) => /\bSafeAreaView\b/.test(i));
    });
    expect(offenders.map(rel)).toEqual([]);
  });

  it('every <Modal> handles the Android hardware back button (onRequestClose)', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/<Modal\b/g)) {
        const lineStart = src.lastIndexOf('\n', m.index!) + 1;
        if (/^\s*(\*|\/\/)/.test(src.slice(lineStart, m.index!))) continue; // mentioned in a comment
        if (!/onRequestClose=/.test(openingTag(src, m.index!))) offenders.push(`${rel(f)}@${m.index}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('every Back button (onPress -> router.back()) has hitSlop or a >=44pt target', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/<(TouchableOpacity|Pressable)\b/g)) {
        const tag = openingTag(src, m.index!);
        if (!/router\.back\(\)|goBack\(\)/.test(tag)) continue;
        if (/hitSlop=/.test(tag)) continue;
        const style = tag.match(/style=\{styles\.(\w+)\}/);
        if (style && BIG.test(styleBlock(src, style[1]))) continue;
        if (style && /width:\s*(4[4-9]|[5-9]\d)/.test(styleBlock(src, style[1])) && /height:\s*(4[4-9]|[5-9]\d)/.test(styleBlock(src, style[1]))) continue;
        offenders.push(`${rel(f)}: ${tag.replace(/\s+/g, ' ').slice(0, 90)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('screens with their own header inset it (headerTopPadding / InsetHeader / a safe-area-context SafeAreaView)', () => {
    const missing: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      const hasBack = /router\.back\(\)/.test(src);
      if (!hasBack) continue;
      const insets =
        /headerTopPadding|InsetHeader|from 'react-native-safe-area-context'/.test(src) &&
        /SafeAreaView|headerTopPadding|InsetHeader/.test(src);
      if (!insets) missing.push(rel(f));
    }
    // Only web-first pages and components that are always rendered inside an already-inset screen may be listed.
    expect(missing).toEqual([]);
  });
});
