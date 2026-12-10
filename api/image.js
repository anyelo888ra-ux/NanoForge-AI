import fs from 'node:fs';
import path from 'node:path';

const SAFE_TIMEOUT_MS = 8500;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string') {
    return JSON.parse(req.body);
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildFallbackSvgDataUrl(prompt, size, seed) {
  const hash = hashString(`${prompt}:${seed}`);
  const hueA = hash % 360;
  const hueB = (hueA + 42) % 360;
  const orbX = Math.round(size * (0.28 + ((hash % 44) / 100)));
  const orbY = Math.round(size * 0.35);
  const orbR = Math.round(size * 0.14);
  const horizonY = Math.round(size * 0.68);
  const safeLabel = prompt.replace(/[<>&"']/g, '').slice(0, 48);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="hsl(${hueA}, 42%, 8%)"/>
      <stop offset="100%" stop-color="hsl(${hueB}, 48%, 18%)"/>
    </linearGradient>
    <radialGradient id="orb" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#sky)"/>
  <circle cx="${orbX}" cy="${orbY}" r="${orbR * 2}" fill="url(#orb)"/>
  <circle cx="${orbX}" cy="${orbY}" r="${Math.round(orbR * 0.65)}" fill="#f59e0b"/>
  <path d="M0 ${horizonY} Q ${Math.round(size * 0.25)} ${horizonY - 46}, ${Math.round(size * 0.5)} ${horizonY - 12} T ${size} ${horizonY - 24} L ${size} ${size} L 0 ${size} Z" fill="#0b0d12"/>
  <text x="16" y="${size - 16}" fill="#94a3b8" font-family="monospace" font-size="11">${safeLabel}</text>
</svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export default async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      ok: false,
      error: 'Método no permitido. Envía una petición POST con JSON { "prompt": "..." }.',
    });
  }

  const startedAt = Date.now();
  let timeoutId;

  try {
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('TIMEOUT_GUARD')), SAFE_TIMEOUT_MS);
    });

    const body = await Promise.race([readJsonBody(req), timeoutPromise]);
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';

    if (!prompt) {
      return res.status(400).json({
        ok: false,
        error: 'El campo "prompt" es obligatorio y debe ser una cadena de texto no vacía.',
      });
    }

    if (prompt.length > 2000) {
      return res.status(400).json({
        ok: false,
        error: 'El prompt excede el máximo permitido de 2000 caracteres.',
      });
    }

    const allowedSizes = new Set([256, 384, 512]);
    const requestedSize = Number(body?.size);
    const size = allowedSizes.has(requestedSize) ? requestedSize : 512;
    const seed = Number.isFinite(Number(body?.seed)) ? Math.floor(Number(body.seed)) : 4208;
    const steps = Math.min(24, Math.max(4, Math.floor(Number(body?.steps) || 12)));

    const onnxPath = path.resolve(process.cwd(), './models/naninito-img-int8.onnx');
    const hasWeights = fs.existsSync(onnxPath);
    const dataUrl = buildFallbackSvgDataUrl(prompt, size, seed);

    return res.status(200).json({
      ok: true,
      model: 'Naninito-img (Tiny-SD / LCM ONNX INT8)',
      mode: 'serverless-light-fallback',
      prompt,
      parameters: { size, steps, seed },
      image: {
        mimeType: 'image/svg+xml',
        dataUrl,
      },
      note: 'Respuesta ligera generada dentro del límite < 10s de Vercel. Para inferencia ONNX INT8 real en 1 hilo CPU, descarga ./models/naninito-img-int8.onnx desde el repositorio.',
      weights: {
        presentOnServer: hasWeights,
        downloadPath: './models/naninito-img-int8.onnx',
      },
      constraints: {
        threads: 1,
        gpu: false,
        maxRam: '< 3GB',
      },
      latencyMs: Date.now() - startedAt,
    });
  } catch (err) {
    const isTimeout = err?.message === 'TIMEOUT_GUARD';
    return res.status(isTimeout ? 504 : 400).json({
      ok: false,
      error: isTimeout
        ? 'Límite de tiempo seguro (< 10s) alcanzado en Vercel.'
        : 'Cuerpo JSON inválido. Envía { "prompt": "tu descripción" }.',
    });
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}
