// Converts the HTML of a Loop page's print view to Markdown.
// Loop renders pages with its "Scriptor" editor: paragraphs and headings are <div class="scriptor-paragraph">
// (headings carry role="heading" aria-level), bold/italic are inline styles on <span>s, links are spans whose
// title starts with the URL, each list item is its own one-item <ul>, and tables are real <table>s whose cells
// hold more Scriptor paragraphs. Checked against real pages in 2026-11.
// Images are already data: URLs in the print view, so they stay inside the .md file. A Loop table is a component
// inside a paragraph (.scriptor-component-block), with its grabber and row-number cells marked aria-hidden.
// Checked 2026-12: task dates and mentions are "pills" whose label sits inside an aria-hidden wrapper, code is a
// text run with class scriptor-code-editor, underline and theme colours are inline styles on text runs.

const LOOP_UI = 'button, svg, [role="toolbar"], tfoot, .scriptor-nonDisplayable-textRun, [data-testid="placeholderTestId"]';
// Pills (task dates, assignees, mentions) keep their label inside an aria-hidden wrapper; other aria-hidden parts are Loop UI
const PILL_LABEL = '[data-testid="SharedPill-LabelId"]';

// headingShift: page titles are "# Title", so Loop's heading level 1 becomes "##"
function loopToMarkdown(html, headingShift = 1) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll(LOOP_UI).forEach(el => el.remove());
  // A pill's wrapper gives way to its labels, so tooltips or placeholders beside them don't leak
  doc.querySelectorAll('[aria-hidden="true"]').forEach(el => el.replaceWith(...el.querySelectorAll(PILL_LABEL)));
  if (!doc.querySelector('.scriptor-paragraph, .scriptor-pageFrame li')) return doc.body.textContent.trim() + '\n';
  const blocks = [];
  collectBlocks(doc.body, blocks, headingShift);
  // Consecutive code paragraphs are one code block in Loop: one fence around their lines
  for (let k = blocks.length - 1; k >= 0; k--) {
    if (!blocks[k].code) continue;
    let first = k;
    while (first > 0 && blocks[first - 1].code) first--;
    const code = blocks.slice(first, k + 1).map(b => b.md).join('\n');
    const fence = '`'.repeat(Math.max(3, longestTicks(code) + 1));
    blocks.splice(first, k - first + 1, { md: `${fence}\n${code}\n${fence}` });
    k = first;
  }
  // List items sit on consecutive lines; everything else is separated by a blank line
  return blocks.map((b, k) => (k === 0 ? '' : b.list && blocks[k - 1].list ? '\n' : '\n\n') + b.md).join('') + '\n';
}

function collectBlocks(el, blocks, headingShift) {
  for (const child of el.children) {
    if (child.tagName === 'TABLE') { const md = tableMarkdown(child); if (md) blocks.push({ md }); }
    else if (child.tagName === 'IMG') blocks.push({ md: imageMarkdown(child) });
    else if (child.tagName === 'LI') blocks.push({ md: listItemMarkdown(child), list: true });
    else if (child.tagName === 'HR' || child.classList.contains('scriptor-horizontal-divider')) blocks.push({ md: '---' });
    // A list item is a Scriptor paragraph around a one-item <ul>: let the LI branch give it its marker
    else if (child.classList.contains('scriptor-paragraph') && !child.querySelector('table, .scriptor-component-block, li')) {
      const runs = [...child.querySelectorAll('.scriptor-textRun')].filter(r => r.textContent);
      // A mention or image beside the code would be lost in a fence: such a paragraph stays inline
      if (runs.length && runs.every(r => r.classList.contains('scriptor-code-editor')) && !child.querySelector('img, [data-testid="resolvedAtMention"]')) {
        blocks.push({ md: runs.map(r => r.textContent).join(''), code: true }); // raw: no style markers inside code
        continue;
      }
      const text = inlineMarkdown(child).trim();
      if (!text) continue;
      const level = child.getAttribute('role') === 'heading' ? Number(child.getAttribute('aria-level')) || 1 : 0;
      blocks.push({ md: level ? `${'#'.repeat(Math.min(6, level + headingShift))} ${text}` : text });
    } else collectBlocks(child, blocks, headingShift);
  }
}

function inlineMarkdown(el) {
  let out = '';
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) { out += node.textContent; continue; }
    if (node.nodeType !== Node.ELEMENT_NODE || node.tagName === 'BR') continue;
    if (node.tagName === 'IMG') { out += imageMarkdown(node); continue; }
    if (node.getAttribute('data-testid') === 'resolvedAtMention') { out += `@${node.textContent.trim()}`; continue; }
    if (node.classList.contains('scriptor-code-editor') && node.textContent) { out += inlineCode(node.textContent); continue; }
    let text = inlineMarkdown(node);
    if (!text.trim()) { out += text; continue; }
    const style = node.getAttribute('style') || '';
    const url = node.getAttribute('href') || (node.classList.contains('scriptor-hyperlink') && (node.getAttribute('title') || '').split('\n')[0]);
    if (url) text = `[${text.trim()}](${url})`;
    const weight = /font-weight:\s*(bold|\d+)/.exec(style);
    if (weight && (weight[1] === 'bold' || Number(weight[1]) >= 600)) text = wrap(text, '**');
    if (/font-style:\s*italic/.test(style)) text = wrap(text, '*');
    if (/line-through/.test(style)) text = wrap(text, '~~');
    if (/text-decoration:[^;]*underline/.test(style)) text = wrap(text, '<u>', '</u>');
    // Loop's theme colours only; the default text colour is a different variable
    const color = /(?:^|;)\s*color:\s*var\(--ms-themeColorPaletteFontColor(\w+)/.exec(style);
    if (color) text = wrap(text, `<span style="color: ${color[1].toLowerCase()}">`, '</span>');
    out += text;
  }
  // ponytail: Markdown characters in the text itself (*, _, `) are not escaped; escape them if exports show stray formatting
  // Two bold runs side by side become one; code spans are skipped, so **** inside code stays
  return out.replace(/(`+)[\s\S]*?\1|\*\*\*\*/g, m => m[0] === '`' ? m : '');
}

// Keeps spaces outside the markers: "**bold** text", not "**bold **text"
function wrap(text, open, close = open) {
  const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  return `${before}${open}${core}${close}${after}`;
}

// Backticks inside need a longer delimiter than their longest run, padded with spaces
function inlineCode(text) {
  const n = longestTicks(text);
  const tick = '`'.repeat(n + 1), pad = n ? ' ' : '';
  return `${tick}${pad}${text}${pad}${tick}`;
}

function longestTicks(text) {
  return Math.max(0, ...(text.match(/`+/g) || []).map(run => run.length));
}

function imageMarkdown(img) {
  // ponytail: Loop's placeholder alt matched in English only
  const alt = (img.getAttribute('alt') || '').replace(/^Image has no description$/, '').replace(/[[\]\s]+/g, ' ').trim();
  const src = (img.getAttribute('src') || '').replace(/[\s()]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  return src ? `![${alt}](${src})` : '';
}

function listItemMarkdown(li) {
  const level = Number(li.getAttribute('aria-level')) || 1;
  const markerText = (/--scriptor-list-marker-text:\s*"([^"]*)"/.exec(li.getAttribute('style') || '') || [])[1] || '';
  let marker = /^\s*[0-9a-z]+[.)]/i.test(markerText) ? `${li.getAttribute('aria-posinset') || 1}.` : '-';
  // ponytail: checklist state read from aria-checked only; no checklist was available to check against
  const box = li.hasAttribute('aria-checked') ? li : li.querySelector('[aria-checked]');
  if (box) marker = `- [${box.getAttribute('aria-checked') === 'true' ? 'x' : ' '}]`;
  return `${'    '.repeat(level - 1)}${marker} ${inlineMarkdown(li).trim()}`;
}

function tableMarkdown(table) {
  const rows = [...table.querySelectorAll('tr')]
    .filter(tr => tr.closest('table') === table) // not rows of a table nested in a cell
    .map(tr => [...tr.children].map(cell => {
      // A cell holds the same blocks as a page: paragraphs, lists, images, even a table. Markdown cells are one line.
      const parts = [];
      collectBlocks(cell, parts, 0);
      const md = parts.length ? parts.map(b => b.code ? inlineCode(b.md) : b.md.replace(/^#+ /, '')).join('\n') : cell.textContent.trim();
      return md.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, '<br>');
    }))
    .filter(cells => cells.length);
  if (!rows.length) return '';
  const width = Math.max(...rows.map(r => r.length));
  const line = cells => `| ${Array.from({ length: width }, (_, k) => cells[k] || '').join(' | ')} |`;
  return [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n');
}
