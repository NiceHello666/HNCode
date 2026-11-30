import fs from 'node:fs';
const f = 'src/index.js';
let s = fs.readFileSync(f, 'utf8');

// Auto mode means "nothing asks" — the TUI's onApproval returns true immediately in that mode.
// The headless front end has to do the same or its Auto setting is a lie: every tool would still
// produce a dialog. Yolo and Ask keep the approval prompt; the full rule engine lives in the TUI
// and is deliberately not duplicated here.
s = s.replace(
  '    onApproval: frontEnd ? async (toolName, args) => {',
  '    onApproval: frontEnd ? async (toolName, args) => {\n      if (cfg.auto) return true;',
);
fs.writeFileSync(f, s, 'utf8');
console.log('auto mode skips approval in -p');
