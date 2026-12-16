// Unit test for worker/index.js (Node 18+, no dependencies): node tests/worker.test.mjs
// cloudflare:email exists only in the Workers runtime, so the test loads a copy of the Worker with that one import
// swapped for a stub that records what would be sent.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'worker', 'index.js'), 'utf8')
  .replace("import { EmailMessage } from 'cloudflare:email';",
    'class EmailMessage { constructor(from, to, raw) { this.from = from; this.to = to; this.raw = raw; } }');
const tmp = join(mkdtempSync(join(tmpdir(), 'ogden-worker-')), 'index.mjs');
writeFileSync(tmp, src);
const worker = (await import(tmp)).default;

const LIVE = 'https://bismillah.connectionbeforedirection.ca';
let failed = 0;
function check(name, ok, detail = '') {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : ' :: ' + detail));
  if (!ok) failed++;
}
function env({ fail = false } = {}) {
  const sent = [];
  return {
    sent,
    ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
    SEND_EMAIL: { send: async (m) => { if (fail) throw new Error('boom'); sent.push(m); } },
  };
}
function post(body, { host = LIVE, origin = LIVE, raw } = {}) {
  return new Request(host + '/api/connect', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: raw !== undefined ? raw : JSON.stringify(body),
  });
}
function decodeBody(raw) {
  const b64 = raw.split('\r\n\r\n').slice(1).join('').replace(/\r\n/g, '');
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}
const base = { fname: 'Amina', lname: 'Test', email: 'amina@example.com', _trap: '' };

// Off-host: a preview or local run never sends.
{ const e = env(); const r = await worker.fetch(post({ ...base, _source: 'MTC' }, { host: 'https://ogden-hub-preview.example.workers.dev' }), e);
  check('503 off the live host, nothing sent', r.status === 503 && e.sent.length === 0, String(r.status)); }
// Pages still come from assets.
{ const e = env(); const r = await worker.fetch(new Request(LIVE + '/mtc/'), e);
  check('pages served from assets', r.status === 200 && (await r.text()) === 'asset'); }
{ const e = env(); const r = await worker.fetch(new Request(LIVE + '/api/connect'), e);
  check('405 on GET', r.status === 405, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post({ ...base, _source: 'MTC' }, { origin: 'https://evil.example' }), e);
  check('403 on a foreign Origin', r.status === 403 && e.sent.length === 0, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post(null, { raw: 'x'.repeat(9000) }), e);
  check('413 over 8 KB', r.status === 413, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post(null, { raw: '{not json' }), e);
  check('400 on bad JSON', r.status === 400, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post({ ...base, _source: 'MTC', _trap: 'bot' }), e);
  check('honeypot: 200, nothing sent', r.status === 200 && e.sent.length === 0, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post({ ...base, _source: 'NOPE' }), e);
  check('422 on unknown form', r.status === 422 && e.sent.length === 0, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post({ ...base, _source: 'MTC', email: 'not-an-email' }), e);
  check('422 on bad email', r.status === 422, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post({ ...base, _source: 'MTC', fname: '' }), e);
  check('422 without a first name', r.status === 422, String(r.status)); }
{ const e = env(); const r = await worker.fetch(post({ ...base, _source: 'MTC', what_pulled: 'x'.repeat(2001) }), e);
  check('422 on an over-long answer', r.status === 422, String(r.status)); }
{ const e = env({ fail: true }); const r = await worker.fetch(post({ ...base, _source: 'MTC' }), e);
  check('502 when sending fails', r.status === 502, String(r.status)); }
// Header injection: a line break in the name must not reach the headers.
{ const e = env(); await worker.fetch(post({ ...base, _source: 'MTC', fname: 'Amina\r\nBcc: x@evil.example' }), e);
  const head = e.sent[0]?.raw.split('\r\n\r\n')[0] || '';
  check('no header injection from the name', e.sent.length === 1 && !/^Bcc:/m.test(head), head); }

// One send per form, with the right sender, recipient, Reply-To, subject and answers.
const SAMPLES = {
  OGDEN: { draw: 'land,community', expression: 'mtc', intention: 'A home rooted in deen', other: 'Salaam' },
  BBOS: { what_you_do: 'A bakery', stage: 'running', what_cost: 'Sleep', what_pulled: 'Barakah' },
  MTC: { path: 'family', stage: 'exploring', what_pulled: 'Community', family: 'yes' },
  OLOS: { project: 'orchard', stage: 'searching', region: 'Ontario', uncertainty: 'Water', other_notes: 'None' },
};
for (const [source, answers] of Object.entries(SAMPLES)) {
  const e = env();
  const r = await worker.fetch(post({ ...base, _source: source, ...answers }), e);
  const m = e.sent[0];
  const head = m ? m.raw.split('\r\n\r\n')[0] : '';
  const body = m ? decodeBody(m.raw) : '';
  const ok = r.status === 200 && e.sent.length === 1 &&
    m.from === 'mtc@connectionbeforedirection.ca' && m.to === 'steward@connectionbeforedirection.ca' &&
    head.includes('From: OGDEN form <mtc@connectionbeforedirection.ca>') &&
    head.includes('Reply-To: <amina@example.com>') &&
    head.includes('Subject: ' + source + ': Amina Test') &&
    Object.values(answers).every((v) => body.includes(v));
  check(source + ': 200, one email, right headers and answers', ok, head + '\n' + body);
}

console.log(failed ? failed + ' FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
