// Render the app icon from HTML.
//
// THE METAPHOR: a prompt mark and a cursor block. An "H" is a letter — it says nothing about
// what the program is, and a single narrow glyph centred in a square reads as an empty badge.
// The prompt chevron is the one shape every terminal user already knows, it is wide enough to
// fill the plate, and it survives 16px because it is two thick strokes rather than a letterform
// whose counters close up.
//
// Chromium typesets the chevron from JetBrains Mono's own ">" glyph, so the weight matches the
// interface; the cursor is a plain rounded rect the same width as the chevron's box.
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const BUILD = path.join(__dirname, '..', 'build');
const MASTER = 512;
const SIZES = [16, 24, 32, 48, 64, 128, 256];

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
  const font = fs.readFileSync(path.join(__dirname, '..', 'src', 'fonts', 'JetBrainsMono-Bold.woff2'))
    .toString('base64');

  // Proportions, as fractions of the plate: the chevron spans 44% of it and the cursor 34%,
  // both on one horizontal baseline so the pair reads as a prompt line rather than two objects.
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: JBM; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 700; }
    html, body { margin: 0; background: transparent; }
    #plate {
      width: ${MASTER}px; height: ${MASTER}px;
      display: flex; align-items: center; justify-content: center;
      background: #1D2126; border-radius: 22%;
    }
    #line { display: flex; align-items: baseline; }
    #chev, #h {
      font-family: JBM; font-weight: 700;
      font-size: ${Math.round(MASTER * 0.46)}px;
      line-height: 0.72;
      color: #E8EBEF;
    }
    #h { margin-left: ${Math.round(MASTER * 0.015)}px; }
    #cursor {
      width: ${Math.round(MASTER * 0.07)}px;
      height: ${Math.round(MASTER * 0.40)}px;
      margin-left: ${Math.round(MASTER * 0.03)}px;
      align-self: center;
      background: #4C9AFF;
      border-radius: ${Math.round(MASTER * 0.02)}px;
    }
  </style></head><body>
    <div id="plate"><div id="line"><div id="chev">&gt;</div><div id="h">H</div><div id="cursor"></div></div></div>
  </body></html>`;

  const win = new BrowserWindow({
    width: MASTER, height: MASTER, show: false, frame: false,
    transparent: true, backgroundColor: '#00000000',
  });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 1200));

  const master = await win.webContents.capturePage();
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
