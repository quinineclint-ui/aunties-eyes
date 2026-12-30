'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFileSync } = require('child_process');

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'are', 'you', 'your', 'from', 'have', 'not', 'but',
  'what', 'where', 'when', 'who', 'why', 'how', 'can', 'about', 'here', 'there', 'into', 'over',
  'just', 'some', 'any', 'all', 'its', 'our', 'their', 'they', 'them', 'will', 'would', 'could'
]);

const ATTITUDES = {
  polite: {
    id: 'polite',
    label: 'Polite Butler',
    greeting: 'Good day. Welcome to the property. May I ask your name and the nature of your visit?',
    closing: 'Thank you. I have logged your visit and will notify the household.',
    refusal: 'I understand. If you do not have scheduled business here, please wait while I alert the property owner.'
  },
  auntie: {
    id: 'auntie',
    label: 'Auntie (Midwestern)',
    greeting: "Ope, hi there! Welcome on up to the porch, hon. Who might I be talkin' to today, and what brings ya by?",
    closing: "Well alrighty then, I got that all jotted down for the family. You take care now, drive safe!",
    refusal: "Now hold on there, hon — you're on private property and you're gonna need to head on out. I'm lettin' the folks know right now."
  },
  delivery: {
    id: 'delivery',
    label: 'Delivery Helper',
    greeting: 'Hello! If you have a delivery or package, please leave it neatly by the front door. Thank you!',
    closing: 'Appreciate the delivery. Have a great rest of your day.',
    refusal: 'If this is not a delivery, please state your name and the reason for your visit.'
  },
  firm: {
    id: 'firm',
    label: 'Firm / After-Hours Security',
    greeting: 'Attention. This property is monitored and recorded. Please state your name and business immediately.',
    closing: 'Your statement has been recorded. Please exit the property promptly unless invited.',
    refusal: 'You have not provided a valid reason to remain on private property. Please leave immediately. Security alerts are being triggered.'
  },
  legal_notice: {
    id: 'legal_notice',
    label: 'Boundary / Official Notice',
    greeting: 'Notice: this area is private property and is being recorded. May I assist you with a question about property boundaries or posted rules?',
    closing: 'For the record, your message and time of visit have been logged. Please comply with posted boundaries.',
    refusal: 'Please respect the recorded property boundaries and posted orders. Remaining without authorization will trigger an alarm and be logged.'
  }
};

const ESCALATE_KEYWORDS = [
  "won't leave", 'not leaving', 'refuse', 'break in', 'smash', 'gun', 'weapon', 'threat',
  'kick', 'steal', 'fight', 'trespass', "don't care", 'shut up', 'screw off', 'mind your own'
];

const DELIVERY_KEYWORDS = ['package', 'delivery', 'ups', 'fedex', 'amazon', 'usps', 'dhl', 'mail', 'drop off', 'courier'];
const BOUNDARY_KEYWORDS = ['line', 'boundary', 'fence', 'survey', 'deed', 'property', 'easement', 'court', 'order', 'rule', 'park', 'driveway', 'trespass', 'yard', 'corner', 'setback', 'access', 'meter', 'utility'];
const IDENTITY_KEYWORDS = ['name is', "i'm ", 'i am ', 'neighbor', 'friend', 'contractor', 'plumber', 'electrician', 'repair', 'here for', 'visiting', 'looking for'];

function extractTextFromFile(filePath, mimeOrExt = '') {
  const ext = path.extname(filePath).toLowerCase() || String(mimeOrExt).toLowerCase();
  if (ext === '.txt' || ext === '.md' || ext === '.csv') {
    try {
      return fs.readFileSync(filePath, 'utf8').slice(0, 60000);
    } catch {
      return '';
    }
  }
  if (ext === '.pdf') {
    try {
      const out = execFileSync('pdftotext', [filePath, '-'], { timeout: 6000, maxBuffer: 2 * 1024 * 1024 });
      return out.toString('utf8').slice(0, 60000);
    } catch {
      return '';
    }
  }
  return '';
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function searchQuotableDocs(docs, keyFacts, query, maxSnippets = 3) {
  const tokens = tokenize(query);
  const candidates = [];

  const addBlock = (sourceTitle, category, text) => {
    const sentences = String(text || '')
      .split(/(?:\r?\n)+|(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 12);
    for (const s of sentences) {
      const lower = s.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (lower.includes(tok)) score += 2;
      }
      if (category === 'court_order' && tokens.some((t) => ['court', 'order', 'distance', 'feet', 'back', 'ban', 'allowed', 'rule'].includes(t))) {
        score += 1;
      }
      if (score > 0) {
        candidates.push({ sourceTitle, category, excerpt: s.slice(0, 260), score });
      }
    }
  };

  if (keyFacts && String(keyFacts).trim()) {
    addBlock('Posted Property Rules', 'rule', keyFacts);
  }
  for (const doc of docs || []) {
    if (!doc.quotable) continue; // strict safety gate: NEVER quote private docs to visitors
    const text = [doc.summary || '', doc.extractedText || ''].filter(Boolean).join('\n');
    addBlock(doc.title || 'Property Document', doc.category || 'rule', text);
  }

  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    const k = c.excerpt.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
    if (out.length >= maxSnippets) break;
  }
  return out;
}

function callLlm(endpoint, model, apiKey, systemPrompt, userMessage, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(endpoint);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return reject(new Error('LLM endpoint must use http:// or https://'));
      }
    } catch (err) {
      return reject(err);
    }

    const isOllamaNative = parsed.pathname.includes('/api/chat');
    const payload = isOllamaNative
      ? {
          model: model || 'llama3.2',
          stream: false,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage }
          ]
        }
      : {
          model: model || 'llama3.2',
          temperature: 0.2,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage }
          ]
        };

    const body = JSON.stringify(payload);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body)
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(parsed, { method: 'POST', headers, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const text = json?.message?.content || json?.choices?.[0]?.message?.content || '';
          if (text) return resolve(String(text).trim());
          return reject(new Error(`Empty LLM response (HTTP ${res.statusCode})`));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('LLM request timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function generateButlerReply({ butlerConfig, docs, visitorMessage, attitudeOverride, cameraName }) {
  const attitudeId = ATTITUDES[attitudeOverride] ? attitudeOverride : (butlerConfig.attitude || 'polite');
  const persona = ATTITUDES[attitudeId] || ATTITUDES.polite;
  const msg = String(visitorMessage || '').trim();
  const lower = msg.toLowerCase();

  const shouldEscalate = Boolean(butlerConfig.autoEscalate !== false) &&
    ESCALATE_KEYWORDS.some((kw) => lower.includes(kw));

  const citations = searchQuotableDocs(docs, butlerConfig.keyFacts, msg, 3);

  // If no visitor speech yet, deliver the persona greeting
  if (!msg) {
    return {
      reply: (butlerConfig.customGreeting || persona.greeting).trim(),
      attitude: attitudeId,
      citations: [],
      escalate: false,
      source: 'scripted'
    };
  }

  // Optional local Ollama / OpenAI-compatible LLM (grounded strictly in quotable docs!)
  if (butlerConfig.llmEnabled && butlerConfig.llmEndpoint) {
    const contextBlock = citations.length
      ? citations.map((c) => `- [${c.sourceTitle}]: ${c.excerpt}`).join('\n')
      : (butlerConfig.keyFacts ? `- [Property Rules]: ${String(butlerConfig.keyFacts).slice(0, 600)}` : 'No matching quotable property documents.');

    const sysPrompt = [
      `You are the property's automated "${persona.label}" speaking at ${cameraName || 'the entrance'}.`,
      'Keep replies concise (1-3 spoken sentences), calm, and strictly factual.',
      'PRIVACY RULES: NEVER state whether the owners or children are home or away, never share personal phone numbers, schedules, or private document contents.',
      'Only cite facts from the APPROVED QUOTABLE EXCERPTS below. Do not invent legal claims or give legal advice.',
      '',
      'APPROVED QUOTABLE EXCERPTS:',
      contextBlock
    ].join('\n');

    try {
      const llmReply = await callLlm(
        butlerConfig.llmEndpoint,
        butlerConfig.llmModel,
        butlerConfig.llmApiKey,
        sysPrompt,
        msg
      );
      return {
        reply: llmReply,
        attitude: attitudeId,
        citations,
        escalate: shouldEscalate,
        source: 'llm'
      };
    } catch {
      // Fall through cleanly to deterministic grounded reply
    }
  }

  // Deterministic, grounded response (works with zero external LLM!)
  if (shouldEscalate) {
    const ref = citations[0] ? ` Per ${citations[0].sourceTitle}: "${citations[0].excerpt}"` : '';
    return {
      reply: `${persona.refusal}${ref}`,
      attitude: attitudeId,
      citations,
      escalate: true,
      source: 'scripted'
    };
  }

  if (citations.length > 0 && BOUNDARY_KEYWORDS.some((kw) => lower.includes(kw))) {
    const quoted = citations.map((c) => `According to ${c.sourceTitle}: "${c.excerpt}"`).join(' ');
    return {
      reply: `${quoted} Please let me know if you have scheduled business, otherwise please respect these boundaries.`,
      attitude: attitudeId,
      citations,
      escalate: false,
      source: 'docs'
    };
  }

  if (DELIVERY_KEYWORDS.some((kw) => lower.includes(kw))) {
    return {
      reply: ATTITUDES.delivery.greeting,
      attitude: attitudeId,
      citations,
      escalate: false,
      source: 'scripted'
    };
  }

  if (IDENTITY_KEYWORDS.some((kw) => lower.includes(kw))) {
    return {
      reply: `${persona.closing}`,
      attitude: attitudeId,
      citations,
      escalate: false,
      source: 'scripted'
    };
  }

  if (citations.length > 0) {
    return {
      reply: `Regarding your question, ${citations[0].sourceTitle} states: "${citations[0].excerpt}" Can you also share your name and reason for visiting?`,
      attitude: attitudeId,
      citations,
      escalate: false,
      source: 'docs'
    };
  }

  return {
    reply: persona.greeting,
    attitude: attitudeId,
    citations: [],
    escalate: false,
    source: 'scripted'
  };
}

module.exports = {
  ATTITUDES,
  extractTextFromFile,
  searchQuotableDocs,
  generateButlerReply
};
