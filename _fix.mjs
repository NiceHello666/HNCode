import fs from 'node:fs';
let c = fs.readFileSync('hncode-gui/src/style.css', 'utf8');
c += `
/* ---- session header ----------------------------------------------------------
 *
 * The pencil is only a affordance on hover — a session title is read, not edited, most of the
 * time. Clicking swaps the label for a plain field so the rename happens in place.
 */
.convo-head { position: relative; }
.convo-rename {
  margin-left: -4px;
  width: 20px; height: 20px;
  border-radius: var(--r-sm);
  color: var(--fg-faint); font-size: 11px;
  opacity: 0;
  transition: opacity .12s ease-out, background .12s ease-out;
}
.convo-head:hover .convo-rename, .convo-rename:focus-visible { opacity: 1; }
.convo-rename:hover { background: var(--panel-2); color: var(--fg); }
.convo-title-input {
  flex: 0 1 320px;
  height: 24px; padding: 0 6px;
  border: 1px solid var(--line); border-radius: var(--r-sm);
  background: var(--input);
  color: var(--fg); font-size: 14px;
  outline: none;
}
`;
fs.writeFileSync('hncode-gui/src/style.css', c, 'utf8');
console.log('rename styled');
