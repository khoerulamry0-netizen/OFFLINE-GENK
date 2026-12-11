import { existsSync, readFileSync } from 'node:fs';

/**
 * Source text of a component plus the parts split out of it (files whose header says
 * "Extracted from <Name>.tsx"), so source-level tests keep working after a file is split.
 */
export function componentSource(name) {
  const own = new URL(name === 'App' ? '../src/App.tsx' : `../src/components/${name}.tsx`, import.meta.url);
  const seen = new Set();
  const read = (url, parentName) => {
    if (seen.has(url.href)) return '';
    seen.add(url.href);
    let text = readFileSync(url, 'utf8');
    for (const m of text.matchAll(/^import\s[^;]*?from\s+'(\.[^']+)';/gm)) {
      const base = new URL(m[1], url);
      const child = ['.tsx', '.ts'].map(ext => new URL(base.href + ext)).find(u => existsSync(u));
      if (!child) continue;
      const childText = readFileSync(child, 'utf8');
      if (childText.includes(`Extracted from ${parentName}.tsx`)) {
        const childName = child.pathname.split('/').pop().replace(/\.tsx?$/, '');
        text += '\n' + read(child, childName);
      }
    }
    return text;
  };
  return read(own, name);
}
