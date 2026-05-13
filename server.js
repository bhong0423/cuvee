'use strict';

const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');

const PORT             = process.env.PORT || 8080;
const GEMINI_API_KEY   = process.env.GEMINI_API_KEY   || '';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript',
  '.css':  'text/css',
  '.png':  'image/png',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
};

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// ── HTTP helpers ─────────────────────────────────────────────────────────────

function httpsPost(opts, body) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(body, 'utf8');
    const req = https.request(
      { ...opts, method: 'POST', headers: { ...opts.headers, 'Content-Length': buf.length } },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      }
    );
    req.on('error', reject);
    req.write(buf);
    req.end();
  });
}

// ── AI backends ──────────────────────────────────────────────────────────────

async function callAnthropic(system, prompt, maxTokens) {
  const body = JSON.stringify({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: prompt }],
  });
  const r = await httpsPost({
    hostname: 'api.anthropic.com',
    path: '/v1/messages',
    headers: {
      'Content-Type':      'application/json',
      'x-api-key':         ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
  }, body);
  if (r.status !== 200) throw new Error(`Anthropic ${r.status}: ${r.body}`);
  const data = JSON.parse(r.body);
  return data.content?.map(c => c.text || '').join('') || '';
}

async function callGemini(system, prompt, maxTokens) {
  const body = JSON.stringify({
    system_instruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: maxTokens, temperature: 0.3 },
  });
  const r = await httpsPost({
    hostname: 'generativelanguage.googleapis.com',
    path: `/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_API_KEY}`,
    headers: { 'Content-Type': 'application/json' },
  }, body);
  if (r.status !== 200) throw new Error(`Gemini ${r.status}: ${r.body}`);
  const data = JSON.parse(r.body);
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

async function ai(system, prompt, maxTokens) {
  if (ANTHROPIC_API_KEY) return callAnthropic(system, prompt, maxTokens);
  if (GEMINI_API_KEY)    return callGemini(system, prompt, maxTokens);
  throw new Error('No API key set. Add ANTHROPIC_API_KEY or GEMINI_API_KEY to enable AI search.');
}

// ── Server ───────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(200, CORS);
    res.end();
    return;
  }

  // AI proxy endpoint (mirrors netlify/functions/claude.js interface)
  if (req.url === '/.netlify/functions/claude' && req.method === 'POST') {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', async () => {
      try {
        const { system = '', prompt = '', maxTokens = 1000 } = JSON.parse(raw || '{}');
        const text = await ai(system, prompt, maxTokens);
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text }));
      } catch (err) {
        res.writeHead(500, { ...CORS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // Static files
  let urlPath = req.url.split('?')[0];
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.join(__dirname, urlPath);
  if (!filePath.startsWith(__dirname)) { res.writeHead(403); res.end('Forbidden'); return; }

  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  const backend = ANTHROPIC_API_KEY ? 'Anthropic (Claude)' : GEMINI_API_KEY ? 'Gemini' : 'none — set ANTHROPIC_API_KEY or GEMINI_API_KEY';
  console.log(`Cuvée → http://localhost:${PORT}`);
  console.log(`AI:     ${backend}`);
});
