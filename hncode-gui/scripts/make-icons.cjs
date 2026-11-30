// Render the app icon from HTML, with the real typeface.
//
// The mark is the letter H set in JetBrains Mono with a cursor block beneath it. Drawing that
// out of rectangles meant guessing at the stroke weight and the counter, and it read as an
// approximation; letting Chromium typeset the actual font is both exact and less code.
//
// Chromium cannot be asked for a PNG at an arbitrary size in one shot, so the window is sized
// to the largest icon and each smaller size is a downscale of that capture.
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BUILD = path.join(__dirname, '..', 'build');
const FONT = path.join(__dirname, '..', 'src', 'fonts', 'JetBrainsMono-Bold.woff2');
const MASTER = 512;                     // capture size; everything else is scaled from it
const SIZES = [16, 24, 32, 48, 64, 128, 256];

// ICO container: a directory of PNG entries, which Vista and later accept.
function toIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = Buffer.alloc(16 * pngs.length);
  let offset = 6 + 16 * pngs.length;
  pngs.forEach((p, i) => {
    const size = p.size >= 256 ? 0 : p.size;
    const at = i * 16;
    entries.writeUInt8(size, at);
    entries.writeUInt8(size, at + 1);
    entries.writeUInt16LE(1, at + 4);
    entries.writeUInt16LE(32, at + 6);
    entries.writeUInt32LE(p.data.length, at + 8);
    entries.writeUInt32LE(offset, at + 12);
    offset += p.data.length;
  });
  return Buffer.concat([header, entries, ...pngs.map((p) => p.data)]);
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const font = fs.readFileSync(FONT).toString('base64');

  // The plate is 78% of the canvas, the letter 62% of the plate, and the cursor sits a fixed
  // gap under the baseline — one vertical axis, the same width as the letter's bounding box.
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: JBM; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 700; }
    html, body { margin: 0; background: transparent; }
    #plate {
      width: ${MASTER}px; height: ${MASTER}px;
      display: flex; align-items: center; justify-content: center;
      background: #1D2126; border-radius: 22%;
    }
    #stack { display: flex; flex-direction: column; align-items: center; }
    #h {
      font-family: JBM; font-weight: 700;
      font-size: ${Math.round(MASTER * 0.50)}px;
      line-height: 0.78;
      color: #E8EBEF;
    }
    #cursor {
      width: ${Math.round(MASTER * 0.335)}px;
      height: ${Math.round(MASTER * 0.082)}px;
      margin-top: ${Math.round(MASTER * 0.045)}px;
      background: #4C9AFF;
      border-radius: ${Math.round(MASTER * 0.018)}px;
    }
  </style></head><body>
    <div id="plate"><div id="stack"><div id="h">H</div><div id="cursor"></div></div></div>
  </body></html>`;

  const win = new BrowserWindow({
    width: MASTER, height: MASTER, show: false, frame: false,
    transparent: true, backgroundColor: '#00000000',
    webPreferences: { offscreen: false },
  });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 1200));

  const shot = await win.webContents.capturePage();
  const master = shot.resize({ width: MASTER, height: MASTER, quality: 'best' });
  fs.writeFileSync(path.join(BUILD, 'icon-master.png'), master.toPNG());

  const pngs = SIZES.map((size) => ({
    size,
    data: nativeImage.createFromBuffer(master.toPNG())
      .resize({ width: size, height: size, quality: 'best' }).toPNG(),
  }));

  fs.writeFileSync(path.join(BUILD, 'icon.png'), pngs[pngs.length - 1].data);
  fs.writeFileSync(path.join(BUILD, 'icon.ico'), toIco(pngs));

  const icons = path.join(BUILD, 'icons');
  fs.mkdirSync(icons, { recursive: true });
  for (const p of pngs) if (p.size >= 32) fs.writeFileSync(path.join(icons, `${p.size}x${p.size}.png`), p.data);

  console.log('wrote icon.ico, icon.png and build/icons/');
  win.destroy();
  app.quit();
});
