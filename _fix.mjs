import fs from 'node:fs';
const f = 'hncode-gui/src/index.html';
let s = fs.readFileSync(f, 'utf8');

// Order in the row, left to right: spacer, context ring, model chip, send. The ring belongs
// beside the model because both describe the request being composed — the window it will use
// and the model that will read it — while the spacer keeps them off the paragraph text.
const ring = `            <button class="ctx-ring" id="ctxRing" type="button" hidden>
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle class="ctx-track" cx="10" cy="10" r="8"/>
                <circle class="ctx-fill" id="ctxFill" cx="10" cy="10" r="8"/>
              </svg>
            </button>
`;
if (s.includes(ring)) s = s.replace(ring, '');

const chip = '            <button class="model-chip" id="modelChip" type="button">';
if (!s.includes(chip)) { console.error('model chip not found'); process.exit(1); }
s = s.replace(chip, ring + chip);

fs.writeFileSync(f, s, 'utf8');
console.log('ring moved beside the model chip');
