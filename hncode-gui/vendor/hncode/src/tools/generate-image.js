// GenerateImage — ask an image model for a picture, and hand the bytes back as media.
//
// WHY A TOOL RATHER THAN A CHAT RESPONSE: /images/generations is a separate endpoint from the chat one. A
// gateway will say so itself — asking `glm/image` on chat/completions answers "use POST /v1/images/generations".
// The chat models here answer "I cannot output images", because the wire format they speak has no way to carry
// one back.
//
// The response is `{ data: [ { url } ] }` or `{ data: [ { b64_json } ] }`. base64 is what this asks for: a url
// is a hosted link that expires in an hour, and the window would show a broken image the next time the
// conversation was opened.
import fs from 'node:fs';
import path from 'node:path';

/** Where the file lands when the caller did not say. Inside the workspace, so a later Read can find it. */
function defaultTarget(workspace, ext) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return path.join(workspace || process.cwd(), `image-${stamp}.${ext}`);
}

/** The provider a model id belongs to, and the credentials for it. */
function providerFor(cfg, wanted) {
  const providers = (cfg.raw && cfg.raw.providers) || {};
  const keys = Object.keys(providers);
  const text = String(wanted || '');

  // THE PREFIX IS A PROVIDER ONLY IF IT NAMES ONE. Model ids look like `provider/name` and a gateway's ids
  // look like `vendor/name` — `glm/image` is a model on the `buddy` provider, not a provider called `glm`. A
  // prefix that is not in the config is part of the model id, and the session's own provider is used.
  const slash = text.indexOf('/');
  const prefix = slash > 0 ? text.slice(0, slash) : '';
  const name = prefix && keys.includes(prefix) ? prefix : (cfg.provider || keys[0] || '');

  const p = providers[name] || {};
  const isCurrent = name === cfg.provider;
  return {
    name,
    baseUrl: String(p.base_url || p.baseUrl || (isCurrent ? cfg.baseUrl : '') || '').replace(/\/+$/, ''),
    apiKey: String(p.api_key || p.apiKey || (isCurrent ? cfg.apiKey : '') || ''),
  };
}

/**
 * The image bytes, whichever way the gateway chose to answer.
 *
 * `b64_json` and `url` are both legal, and which one arrives depends on a request field the gateway may ignore.
 */
/**
 * What these bytes actually are, from their magic number.
 *
 * A gateway's `b64_json` is whatever its backend produced, and writing `image/png` for all of them puts a JPEG
 * behind a PNG content type — which the window renders as a broken image, with nothing saying why.
 */
function sniffMime(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 3 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  return 'image/png';
}

export async function readImage(json) {
  const first = Array.isArray(json && json.data) ? json.data[0] : null;
  if (!first) return null;
  if (typeof first.b64_json === 'string' && first.b64_json) {
    const buf = Buffer.from(first.b64_json, 'base64');
    if (!buf.length) return null;
    return { data: first.b64_json, mimeType: sniffMime(buf) };
  }
  if (typeof first.url === 'string' && first.url) {
    // A HOSTED URL IS FETCHED ONCE, HERE. The window would show it until it expired and then never again.
    const res = await fetch(first.url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return null;
    // THE BYTES DECIDE, NOT THE HEADER. A gateway that proxies another host often reports the wrong type.
    const mimeType = sniffMime(buf) || res.headers.get('content-type') || 'image/png';
    return { data: buf.toString('base64'), mimeType };
  }
  return null;
}

export const spec = {
  name: 'GenerateImage',
  description: [
    'Draw a picture from a text prompt, and show it in the conversation.',
    '',
    'Use one of the image models the provider offers — `/v1/images/generations` is a different endpoint from the',
    'chat one, so a chat model cannot do this however it is asked. Leave `model` empty to use the configured',
    'image model.',
    '',
    'The image is saved to the workspace and attached, so a later Read can open it again.',
  ].join('\n'),
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'What to draw, in as much detail as the picture needs.' },
      model: { type: 'string', description: 'Provider/model for the image. Defaults to the session image model.' },
      path: { type: 'string', description: 'Where to save it. Defaults to image-<timestamp>.png in the workspace.' },
      size: { type: 'string', description: 'WxH, e.g. 1024x1024. Omitted means the provider decides.' },
    },
    required: ['prompt'],
  },
  async execute(args, ctx) {
    const prompt = String(args.prompt || '').trim();
    if (!prompt) return 'Error: prompt must not be empty.';

    const cfg = ctx || {};
    const wanted = String(args.model || (cfg.raw && cfg.raw.image_model) || '').trim();
    const prov = providerFor(cfg, wanted);
    if (!prov.baseUrl) return 'Error: no base URL for the image provider. Set one in Settings, Providers.';
    if (!prov.apiKey) return 'Error: no API key for the image provider. Set one in Settings, Providers.';

    const body = { prompt, n: 1 };
    // THE MODEL ID IS WHATEVER THE GATEWAY KNOWS. Some want the full `provider/model`, some only the bare name;
    // the caller passes one and it is used as given.
    if (wanted) body.model = wanted;
    if (args.size) body.size = String(args.size);
    // ASKED FOR BYTES. A url expires; the conversation does not.
    body.response_format = 'b64_json';

    let json = null;
    try {
      const res = await fetch(`${prov.baseUrl}/images/generations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${prov.apiKey}` },
        body: JSON.stringify(body),
        signal: ctx.signal || AbortSignal.timeout(180_000),
      });
      const text = await res.text();
      if (!res.ok) {
        // THE GATEWAY'S OWN WORDS. A 400 saying "this channel does not support image generation" is the
        // difference between a wrong model and a wrong provider, and the model reading this needs to know which.
        return `Error: the image endpoint answered HTTP ${res.status}: ${text.slice(0, 300)}`;
      }
      json = JSON.parse(text);
    } catch (e) {
      return `Error: ${(e && e.message) || e}`;
    }

    const image = await readImage(json).catch(() => null);
    if (!image) return 'Error: the endpoint answered without an image. Try another model.';

    const target = args.path
      ? path.resolve(String(args.path))
      : defaultTarget(cfg.workspace || (cfg.raw && cfg.raw.workspace), 'png');
    try {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, Buffer.from(image.data, 'base64'));
    } catch (e) {
      return `Error: could not save the image to ${target}: ${e.message}`;
    }

    const sizeKB = Math.round(Buffer.from(image.data, 'base64').length / 1024);
    return {
      text: `[image] ${target} (${sizeKB}KB, ${image.mimeType})`,
      media: [{ type: 'image', mimeType: image.mimeType, data: image.data }],
      _receipt: `Generated an image (${sizeKB}KB) and saved it to ${path.basename(target)}`,
    };
  },
};
