// bismillah.connectionbeforedirection.ca: the OGDEN site. Everything is a static file from this repo except
// POST /api/connect, which the four connect forms (OGDEN, BBOS, MTC, OLOS) use. It sends one plain-text email
// to the verified Email Routing destination, with Reply-To set to the visitor so a reply goes straight to them.
// Modelled on the .ca site's form route (common-ground repo, website/worker/index.js).
import { EmailMessage } from 'cloudflare:email';

const HOST = 'bismillah.connectionbeforedirection.ca';
const FROM = 'mtc@connectionbeforedirection.ca';
const TO = 'steward@connectionbeforedirection.ca'; // must match the send_email binding's destination_address
const MAX_BYTES = 8 * 1024;
const MAX_FIELD = 2000;
const EMAIL_RE = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]{2,}$/;

// Each form's fields, in the order the page asks them, with the label the email shows.
// fname, lname and email are common to all four and come first.
const FORMS = Object.freeze({
  __proto__: null,
  // Labels are the pages' own questions, word for word.
  OGDEN: { page: '/connect/', fields: [['draw', 'What is drawing you here?'], ['expression', 'Which expression feels closest?'],
    ['intention', 'What are you trying to build or be part of?'], ['other', 'Anything else we should know?']] },
  BBOS: { page: '/bbos/connect/', fields: [['what_you_do', 'What are you building or running?'], ['stage', 'Where are you right now?'],
    ['what_cost', 'What has building this cost you?'], ['what_pulled', 'What brought you here?']] },
  MTC: { page: '/mtc/connect/', fields: [['path', 'What is calling you?'], ['stage', 'Where are you right now?'],
    ['what_pulled', 'What brought you here?'], ['family', 'Are you coming with family?']] },
  OLOS: { page: '/olos/connect/', fields: [['project', 'What are you building on the land?'], ['stage', 'Where are you in the land search?'],
    ['region', 'What region are you searching in?'], ['uncertainty', 'What is your biggest uncertainty right now?'],
    ['other_notes', 'Anything else we should know?']] },
});

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

// One line, no control characters: keeps visitor text out of the mail headers.
function clean(v) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
}

// Line breaks kept, other control characters dropped: for answers, which only go in the body.
function cleanBlock(v) {
  return typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim() : '';
}

function b64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function encodeHeader(str) {
  return /^[\x20-\x7e]*$/.test(str) ? str : '=?UTF-8?B?' + b64(str) + '?=';
}

function buildRaw({ subject, replyTo, text }) {
  const id = crypto.randomUUID() + '@connectionbeforedirection.ca';
  const body = b64(text).replace(/.{76}/g, '$&\r\n');
  return [
    'From: OGDEN form <' + FROM + '>',
    'To: <' + TO + '>',
    'Reply-To: <' + replyTo + '>',
    'Subject: ' + encodeHeader(subject),
    'Date: ' + new Date().toUTCString().replace('GMT', '+0000'),
    'Message-ID: <' + id + '>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '',
  ].join('\r\n');
}

async function handleConnect(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'Use POST.' });
  // Only the site's own pages may send.
  if (request.headers.get('Origin') !== 'https://' + HOST) return json(403, { error: 'Wrong origin.' });
  const raw = await request.text();
  if (raw.length > MAX_BYTES) return json(413, { error: 'Request too large.' });
  let data;
  try { data = JSON.parse(raw); } catch { return json(400, { error: 'Not valid JSON.' }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return json(400, { error: 'Not valid JSON.' });

  const email = clean(data.email);
  // Honeypot filled: answer as if sent, send nothing. Only the email is logged, so a real visitor caught by
  // autofill can still be found and reached; no name, no answers.
  if (clean(data._trap)) {
    console.log('honeypot hit', JSON.stringify({ email }));
    return json(200, { ok: true });
  }

  const source = clean(data._source);
  const form = FORMS[source];
  const fname = clean(data.fname), lname = clean(data.lname);
  if (!form || !fname || !EMAIL_RE.test(email)) {
    return json(422, { error: 'A first name and a valid email are required.' });
  }
  const answers = form.fields.map(([key, label]) => [label, cleanBlock(data[key])]);
  if ([fname, lname, email, ...answers.map((a) => a[1])].some((f) => f.length > MAX_FIELD)) {
    return json(422, { error: 'Each answer must be ' + MAX_FIELD + ' characters or fewer.' });
  }

  const name = (fname + ' ' + lname).trim();
  const text = 'New message from the ' + source + ' connect page (' + HOST + form.page + ').\n\n' +
    'Name: ' + name + '\n' +
    'Email: ' + email + '\n\n' +
    answers.filter((a) => a[1]).map(([label, value]) => label + ':\n' + value + '\n').join('\n') +
    '\nReply to this email to answer ' + fname + ' directly.\n';
  const subject = source + ': ' + name;

  try {
    await env.SEND_EMAIL.send(new EmailMessage(FROM, TO, buildRaw({ subject, replyTo: email, text })));
  } catch (err) {
    console.error('send failed', err && err.message);
    return json(502, { error: 'Sending failed.' });
  }
  return json(200, { ok: true });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/connect') {
      // Only the live domain sends. A branch preview or a local run answers 503 and sends nothing,
      // so a public preview never exposes a working submission endpoint (same rule as the .ca site).
      if (url.hostname !== HOST) return json(503, { error: 'Sending is off outside ' + HOST + '.' });
      return handleConnect(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
