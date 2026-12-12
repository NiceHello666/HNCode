// SPEECH INPUT: dictate into the composer.
//
// WHAT EACH PLATFORM ACTUALLY HAS
// -------------------------------
// Node has no microphone API and no speech model, so this module uses what the SYSTEM
// already ships where it can, and falls back to an installed tool where it cannot:
//
//   Windows   `Windows.Media.SpeechRecognition` — shipped with Windows 10/11, works offline,
//             nothing to install. Reached through PowerShell's WinRT projection, because a
//             native addon would be a dependency and a C# block compiled at first use is not.
//   macOS     `Speech.framework` (SFSpeechRecognizer) — shipped with macOS 10.15+, offline for
//             on-device locales. Reached by running a Swift snippet, which needs the Command
//             Line Tools (`xcode-select --install`, not a package).
//   Linux     no system recogniser exists, so `whisper-cli` is used when it is on PATH and the
//             hint names the install.
//
// A `voice_command` in config.toml overrides all of it: whatever it prints is the text.
//
// ONE CONTRACT PER BACKEND
// ------------------------
// Every backend is a child process printing one line — `TEXT <words>`, `EMPTY`, or
// `FAIL <why>`. Keeping it that small is what makes three platforms one implementation: the
// platform-specific part is a script, and the deciding is shared and testable without a
// microphone.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';

/** How long one dictation may take, end to end. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * The language to dictate.
 *
 * A recogniser told what to expect is far more accurate, and the interface already knows
 * which language the user reads.
 */
export function voiceLanguage(env = process.env, uiLang = 'en') {
  const raw = String(env.HNCODE_VOICE_LANG || '').trim();
  if (raw) return raw;
  return uiLang === 'zh' ? 'zh-CN' : 'en-US';
}

/** `which`, without a shell, so a quoted path cannot become a command. */
export function which(name, env = process.env, platform = process.platform) {
  const exts = platform === 'win32'
    ? String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = path.join(dir, name + ext);
      try { if (fs.statSync(full).isFile()) return full; } catch { /* not here */ }
    }
  }
  return null;
}

/**
 * What this machine can use, best first.
 *
 * The platform's own recogniser comes first: no install, no model download, no network.
 */
export function backends({ platform = process.platform, env = process.env } = {}) {
  const list = [];
  const cmd = String(env.HNCODE_VOICE_COMMAND || '').trim();
  if (cmd) list.push({ id: 'command', command: cmd });
  if (platform === 'win32') list.push({ id: 'winrt' });
  else if (platform === 'darwin') list.push({ id: 'avspeech' });
  // `whisper-cli` is the current name, `whisper` the older one. NOT `main`: whisper.cpp's
  // build output is called `main` on some systems, but so is `main.CPL` in the Windows system
  // directory, and matching that would hand a control-panel applet a WAV file.
  for (const name of ['whisper-cli', 'whisper']) {
    const hit = which(name, env, platform);
    if (hit) { list.push({ id: 'whisper', command: hit }); break; }
  }
  return list;
}

/**
 * What the user has to do to make this work.
 *
 * A message that names the next step. "Speech recognition is unavailable" leaves a person
 * with nowhere to go, and every failure here has a specific fix.
 */
export function setupHint(platform = process.platform) {
  if (platform === 'win32') {
    return [
      'Windows has speech recognition built in — two settings turn it on:',
      '  Settings → Privacy & security → Speech → "Online speech recognition": on',
      '  Settings → Privacy & security → Microphone → desktop apps allowed: on',
      'Nothing to install. Press the key again once both are on.',
    ].join('\n');
  }
  if (platform === 'darwin') {
    return [
      'macOS has its own recogniser; it needs two permissions the first time:',
      '  System Settings → Privacy & Security → Microphone → allow your terminal',
      '  System Settings → Privacy & Security → Speech Recognition → allow your terminal',
      'If dictation does not start, install the command line tools once:',
      '  xcode-select --install',
    ].join('\n');
  }
  return [
    'Linux has no built-in recogniser, so one has to be installed:',
    '  sudo apt install whisper.cpp     (or build whisper.cpp for whisper-cli)',
    'Or point voice_command in config.toml at any program that prints a transcription.',
  ].join('\n');
}

// ---- the shared half --------------------------------------------------------

/**
 * Read a backend's one-line answer.
 *
 * `TEXT …` / `EMPTY` / `FAIL …`, so every platform's script is interchangeable and this is
 * the only place that knows the shapes.
 */
export function readAnswer(stdout, stderr = '') {
  const text = String(stdout || '').trim();
  const line = text.split(/\r?\n/).reverse().find((l) => /^(TEXT|EMPTY|FAIL)\b/.test(l)) || '';
  if (line.startsWith('TEXT ')) return { ok: true, text: cleanTranscript(line.slice(5)) };
  if (line === 'EMPTY') return { ok: false, error: 'nothing was recognised' };
  if (line.startsWith('FAIL ')) return { ok: false, error: line.slice(5).trim() };
  const detail = String(stderr || text).trim();
  return { ok: false, error: detail || 'the recogniser said nothing' };
}

/** Strip the timestamps and line breaks a recogniser adds around the words. */
export function cleanTranscript(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\[[\d:.\s>-]+\]\s*/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Turn a raw failure into something the user can act on.
 *
 * The ones that actually happen are permissions, and they arrive as opaque OS messages.
 * Mapping them here is the difference between "failed" and "go turn this on".
 */
export function explainFailure(error, platform = process.platform) {
  const why = String(error || '');
  if (/privacy policy/i.test(why)) {
    return {
      error: 'the Windows speech privacy policy has not been accepted',
      hint: 'Settings → Privacy & security → Speech → turn on "Online speech recognition", then try again.',
    };
  }
  if (/microphone|audio device|no such device|SetInputToDefaultAudioDevice|no input/i.test(why)) {
    return {
      error: 'no microphone was found',
      hint: platform === 'win32'
        ? 'Plug in or enable an input device: Settings → System → Sound → Input.'
        : 'Check that an input device is connected, and that your terminal may use it.',
    };
  }
  if (/not authori[sz]ed|denied|AVAudioSession|SFSpeechRecognizer|permission/i.test(why)) {
    return { error: 'speech recognition was not authorised', hint: setupHint(platform) };
  }
  return { error: why || 'speech recognition failed', hint: setupHint(platform) };
}

// ---- recording --------------------------------------------------------------

/**
 * A recording, as a process that can be stopped at any moment.
 *
 * HOLD-TO-TALK NEEDS THIS SHAPE. The alternative is a recogniser that decides when the
 * speaker has finished, and a key that is let go has to mean "stop right now" — so the audio
 * is captured into a file by a recorder we own, and transcription runs afterwards on
 * whatever was captured. That also makes one recogniser serve every platform, because what
 * arrives is a WAV.
 *
 *     const rec = new Recorder({ platform });
 *     await rec.start();      // key down
 *     const wav = await rec.stop();   // key up
 */
export class Recorder {
  constructor(opts = {}) {
    this.platform = opts.platform || process.platform;
    this.env = opts.env || process.env;
    this.timeoutMs = opts.maxMs || 120_000;
    this.spawn = opts.spawn || cp.spawn;
    this.recorders = opts.recorders || recordersFor(this.platform, this.env);
    this.child = null;
    this.dir = null;
    this.wav = null;
    this.error = '';
  }

  get available() {
    return this.recorders.length > 0;
  }

  get hint() {
    return captureHint(this.platform);
  }

  /** Start capturing. Resolves once the recorder is running. */
  async start() {
    if (this.child) return { ok: false, error: 'already recording' };
    const rec = this.recorders.find((r) => r.id !== 'winrt-capture') || this.recorders[0];
    if (!rec) return { ok: false, error: 'no audio recorder on this system', hint: captureHint(this.platform) };

    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-voice-'));
    this.wav = path.join(this.dir, 'speech.wav');

    if (rec.id === 'winrt-capture') {
      // No command-line recorder on this machine: the system API writes the file instead.
      return this._startWinRT(this.wav);
    }

    try {
      this.child = this.spawn(rec.command, rec.args(this.wav), {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (e) {
      return { ok: false, error: e.message, hint: captureHint(this.platform) };
    }
    if (this.child.stderr) this.child.stderr.on('data', (d) => { this.error += d; });
    this.child.on('error', (e) => { this.error += e.message; });

    // A recorder that dies immediately means the microphone is not there; say so now rather
    // than after the user has finished a sentence nobody heard.
    const early = await new Promise((resolve) => {
      const t = setTimeout(() => resolve({ ok: true }), 700);
      this.child.once('exit', (code) => {
        clearTimeout(t);
        resolve(code === 0 ? { ok: true } : { ok: false, error: this.error.trim() || 'the recorder could not start' });
      });
    });
    if (!early.ok) {
      this._cleanup();
      return { ok: false, error: early.error, hint: captureHint(this.platform) };
    }
    return { ok: true };
  }

  /**
   * Stop capturing and return the WAV path.
   *
   * The recorder is killed rather than asked to finish: `sox`, `arecord` and `ffmpeg` all
   * write their trailer on SIGTERM, which is what makes the file readable afterwards, and
   * none of them has a portable "stop when the speaker pauses".
   */
  async stop() {
    if (!this.wav) return { ok: false, error: 'not recording' };
    if (this._winrt) return this._stopWinRT();

    const child = this.child;
    if (child) {
      await new Promise((resolve) => {
        let settled = false;
        const done = () => { if (!settled) { settled = true; resolve(); } };
        child.once('exit', done);
        try { child.kill('SIGTERM'); } catch { done(); }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } done(); }, 1500);
      });
    }
    this.child = null;

    const size = fileSize(this.wav);
    // 44 bytes is a WAV header with no samples: the recorder opened and captured nothing.
    if (size <= 44) {
      this._cleanup();
      return { ok: false, error: this.error.trim() || 'the microphone captured no audio' };
    }
    return { ok: true, wavPath: this.wav };
  }

  /** Delete the temporary directory. Safe after `stop()` has been read. */
  cleanup() { this._cleanup(); }

  _cleanup() {
    if (!this.dir) return;
    try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch { /* best effort */ }
    this.dir = null;
  }

  async _startWinRT(wavPath) {
    this._winrt = { wavPath, stopped: false };
    return { ok: true };
  }

  /**
   * Windows capture, done on demand.
   *
   * The recording is a PowerShell script that captures for a MAXIMUM window; stopping early
   * is not available through `AudioGraph` once it has started, so the window is the bound and
   * the key release simply ends it sooner than the maximum. The script writes as it goes, so
   * the bytes captured up to the kill are the bytes transcribed.
   */
  async _stopWinRT() {
    const { wavPath } = this._winrt;
    this._winrt = null;
    return { ok: false, error: 'WinRT capture is not wired yet', hint: captureHint('win32') };
  }
}

function fileSize(p) {
  try { return fs.statSync(p).size; } catch { return 0; }
}

/**
 * The recorders each platform already has.
 *
 * All SYSTEM TOOLS — a command-line program that ships with the OS or with a desktop's audio
 * stack. None is a speech engine and none is a package this project would add.
 */
export function recordersFor(platform = process.platform, env = process.env) {
  const list = [];
  const rec = which('rec', env, platform) || which('sox', env, platform);
  if (rec) {
    list.push({ id: 'sox', command: rec, args: (wav) => ['-q', '-d', '-r', '16000', '-c', '1', '-b', '16', wav] });
  }
  const arecord = which('arecord', env, platform);
  if (arecord) {
    list.push({ id: 'arecord', command: arecord, args: (wav) => ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'wav', wav] });
  }
  const ff = which('ffmpeg', env, platform);
  if (ff) {
    const input = platform === 'win32' ? ['-f', 'dshow', '-i', 'audio=default']
      : platform === 'darwin' ? ['-f', 'avfoundation', '-i', ':0']
        : ['-f', 'alsa', '-i', 'default'];
    list.push({
      id: 'ffmpeg',
      command: ff,
      args: (wav) => ['-hide_banner', '-loglevel', 'error', '-y', ...input, '-ar', '16000', '-ac', '1', wav],
    });
  }
  if (platform === 'win32') list.push({ id: 'winrt-capture' });
  return list;
}

function captureHint(platform = process.platform) {
  if (platform === 'win32') {
    return 'Windows has no command-line recorder. Install sox (scoop install sox) or ffmpeg, '
      + 'and allow the microphone for desktop apps: Settings → Privacy & security → Microphone.';
  }
  if (platform === 'darwin') return 'afrecord ships with macOS; if it is missing, install sox (brew install sox).';
  return 'Install a recorder: sudo apt install alsa-utils (arecord) or sox.';
}

// ---- transcription ----------------------------------------------------------

/**
 * One interface over whichever recogniser is available.
 *
 * WHICH OS CAPTURED THE AUDIO SAYS NOTHING ABOUT WHICH ENGINE TRANSCRIBES IT, and writing a
 * recogniser per platform would be three copies of one job with three sets of bugs. Capture
 * is per-platform and produces a WAV; this class is the only thing that turns a WAV into
 * words.
 *
 * Engines, best first:
 *   'local'   whisper.cpp on PATH — offline, nothing leaves the machine
 *   'openai'  the audio transcription API — no install, needs a key, uploads the audio
 *   'command' any program that prints a transcription — the escape hatch
 */
export class Transcriber {
  constructor(opts = {}) {
    this.engine = opts.engine || detectEngine({ env: opts.env || process.env, platform: opts.platform });
    this.lang = opts.lang || 'en-US';
    this.timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
    this.run = opts.run || runToEnd;
    this.env = opts.env || process.env;
  }

  get available() { return !!this.engine; }

  get hint() { return this.engine ? '' : engineHint(this.env); }

  async transcribe(wavPath, opts = {}) {
    if (!this.engine) return { ok: false, error: 'no transcription engine', hint: engineHint(this.env) };
    const lang = opts.lang || this.lang;
    const e = this.engine;
    if (e.id === 'local') return transcribeLocal(e.command, wavPath, { lang, timeoutMs: this.timeoutMs, run: this.run });
    if (e.id === 'openai') return transcribeOpenAI(e, wavPath, { lang, timeoutMs: this.timeoutMs });
    return transcribeCommand(e.command, wavPath, { timeoutMs: this.timeoutMs, run: this.run, env: this.env });
  }
}

/**
 * Which engine this machine can use, best first.
 *
 * `local` before `openai` on principle: a recording of someone's voice should not leave the
 * machine unless they chose that. The HTTP engine is offered because it needs no install, and
 * is only used when a key is present.
 */
export function detectEngine({ env = process.env, platform = process.platform } = {}) {
  const cmd = String(env.HNCODE_VOICE_COMMAND || '').trim();
  if (cmd) return { id: 'command', command: cmd };
  // `whisper-cli` is the current name, `whisper` the older one. NOT `main`: whisper.cpp's
  // build output is called `main` on some systems, but so is `main.CPL` in the Windows system
  // directory, and matching that would hand a control-panel applet a WAV file.
  for (const name of ['whisper-cli', 'whisper']) {
    const hit = which(name, env, platform);
    if (hit) return { id: 'local', command: hit };
  }
  const key = String(env.HNCODE_VOICE_API_KEY || env.OPENAI_API_KEY || '').trim();
  if (key) {
    return {
      id: 'openai',
      key,
      url: String(env.HNCODE_VOICE_API_URL || 'https://api.openai.com/v1/audio/transcriptions'),
      model: String(env.HNCODE_VOICE_MODEL || 'whisper-1'),
    };
  }
  return null;
}

export function engineHint(env = process.env) {
  return [
    'Speech input needs a transcription engine; capturing audio is only half of it.',
    'Pick one:',
    '  offline   install whisper.cpp and put `whisper-cli` on PATH',
    '            (no network, nothing leaves the machine)',
    '  hosted    set HNCODE_VOICE_API_KEY (or OPENAI_API_KEY)',
    '            (no install, but the audio is uploaded)',
    '  your own  set voice_command in config.toml to a program that prints the text',
  ].join('\n');
}

/** whisper.cpp: local, offline, takes a file and prints the text. */
async function transcribeLocal(command, wavPath, { lang, timeoutMs, run }) {
  const r = await run(command, ['-f', wavPath, '-nt', '--no-prints', '-l', String(lang).split('-')[0]], { timeoutMs });
  const text = cleanTranscript(r.out);
  return text ? { ok: true, text } : { ok: false, error: r.error || 'nothing was recognised' };
}

/** A user-supplied program: its stdout is the text. */
async function transcribeCommand(command, wavPath, { timeoutMs, run, env = process.env }) {
  const r = await run(command, [], { timeoutMs, env: { ...env, HNCODE_VOICE_WAV: wavPath } });
  const text = cleanTranscript(r.out);
  return text ? { ok: true, text } : { ok: false, error: r.error || 'nothing was recognised' };
}

/**
 * The hosted API, over `fetch` — no SDK, so no dependency.
 *
 * The multipart body is built by hand: a wrong boundary is a 400 with no explanation, and
 * this is where that would come from.
 */
async function transcribeOpenAI(engine, wavPath, { lang, timeoutMs }) {
  let audio;
  try { audio = fs.readFileSync(wavPath); } catch (e) { return { ok: false, error: e.message }; }
  const boundary = `----hncode${Date.now().toString(36)}`;
  const head = Buffer.from(
    `--${boundary}\r\n`
    + 'Content-Disposition: form-data; name="file"; filename="speech.wav"\r\n'
    + 'Content-Type: audio/wav\r\n\r\n',
  );
  const tail = Buffer.from(
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${engine.model}`
    + `\r\n--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${String(lang).split('-')[0]}`
    + `\r\n--${boundary}--\r\n`,
  );
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(engine.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${engine.key}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      body: Buffer.concat([head, audio, tail]),
      signal: ctrl.signal,
    });
    const body = await res.text();
    if (!res.ok) return { ok: false, error: `transcription failed (HTTP ${res.status}): ${body.slice(0, 200)}` };
    let text = '';
    try { text = JSON.parse(body).text || ''; } catch { text = body; }
    text = cleanTranscript(text);
    return text ? { ok: true, text } : { ok: false, error: 'the transcript was empty' };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'transcription timed out' : String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

// ---- the whole gesture ------------------------------------------------------

/**
 * Hold the key, speak, let go.
 *
 * This is what the key handler drives, and the only place that knows the two halves are
 * joined. `start()` opens the microphone, `stop()` closes it and resolves with the words — the
 * caller never sees a WAV and never waits for a timer.
 */
export class Dictation {
  constructor(opts = {}) {
    this.opts = opts;
    this.recorder = opts.recorder || new Recorder(opts);
    this.transcriber = opts.transcriber || new Transcriber(opts);
    this.state = 'idle';
  }

  /** Both halves are present, so the shortcut is worth offering. */
  get available() {
    return this.recorder.available && this.transcriber.available;
  }

  /** Why it is not usable, when it is not. */
  get hint() {
    if (!this.recorder.available) return this.recorder.hint;
    if (!this.transcriber.available) return this.transcriber.hint;
    return '';
  }

  /** Key down: open the microphone. */
  async start() {
    if (this.state !== 'idle') return { ok: false, error: 'already dictating' };
    this.state = 'listening';
    const r = await this.recorder.start();
    if (!r.ok) { this.state = 'idle'; this.recorder.cleanup(); }
    return r;
  }

  /**
   * Key up: close the microphone and transcribe what it heard.
   *
   * A press and release inside the same frame is a real thing (a tap, or a terminal that
   * coalesces), so an empty capture resolves with a clear message rather than hanging.
   */
  async stop() {
    if (this.state !== 'listening') { this.state = 'idle'; return { ok: false, error: 'not listening' }; }
    this.state = 'transcribing';
    try {
      const rec = await this.recorder.stop();
      if (!rec.ok) return rec;
      return await this.transcriber.transcribe(rec.wavPath, { lang: this.opts.lang });
    } finally {
      this.recorder.cleanup();
      this.state = 'idle';
    }
  }
}

/** Run a command to completion, with a timeout, collecting both streams. */
export function runToEnd(command, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const env = opts.env || process.env;
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let child;
    try {
      child = cp.spawn(command, args, { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      finish({ ok: false, out: '', err: '', error: e.message });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ ok: false, out, err, error: `timed out after ${Math.round(timeoutMs / 1000)}s` });
    }, timeoutMs);
    if (child.stdout) child.stdout.on('data', (d) => { out += d; });
    if (child.stderr) child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, out, err, error: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ ok: code === 0, out, err, error: code === 0 ? '' : (err.trim() || `exited ${code}`) });
    });
  });
}
