import assert from 'node:assert/strict';
import fs from 'node:fs';

for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
  const html = fs.readFileSync(`${tree}/options/options.html`, 'utf8');
  const js = fs.readFileSync(`${tree}/options/options.js`, 'utf8');
  const css = fs.readFileSync(`${tree}/options/options.css`, 'utf8');
  assert.ok(/id="options_search"/.test(html), `${tree}: options search input missing`);
  assert.ok(/id="clear_options_search"/.test(html), `${tree}: options search clear button missing`);
  assert.ok(/function optionsPageSearch\(\)/.test(js), `${tree}: optionsPageSearch missing`);
  assert.ok(/function clearOptionsSearch\(\)/.test(js), `${tree}: clearOptionsSearch missing`);
  assert.ok(/active_options_page/.test(js), `${tree}: options page memory missing`);
  assert.ok(/\.options_search/.test(css) && /\.clear_options_search/.test(css), `${tree}: options search CSS missing`);
}

console.log('phase5 verification passed');
