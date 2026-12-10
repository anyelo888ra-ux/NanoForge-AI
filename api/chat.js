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

function buildLightweightFornaReply(prompt, hasWeights) {
  const normalized = prompt.toLowerCase();
  let answer = '';

  if (normalized.includes('hola') || normalized.includes('buenas')) {
    answer =
      'Hola. Soy Forna en modo API ligera de NanoForge AI. Puedes consultarme en línea o ejecutar mi modelo completo SmolLM2-135M Q4 localmente en tu navegador desde ./models/forna-135m-q4.gguf.';
  } else if (normalized.includes('webassembly') || normalized.includes('wasm')) {
    answer =
      'WebAssembly permite ejecutar inferencia de IA directamente en el navegador en un solo hilo de CPU (n_threads=1), sin GPU dedicada y manteniendo tus datos privados en tu equipo.';
  } else if (normalized.includes('modelo') || normalized.includes('descargar') || normalized.includes('forna')) {
    answer =
      'Forna utiliza SmolLM2-135M-Instruct cuantizado en Q4/Q3 desde ./models/forna-135m-q4.gguf (o dividido en ./models/forna-00001-of-00002.gguf para GitHub).';
  } else {
    answer =
      `Solicitud recibida para Forna: "${prompt.slice(0, 140)}". El servidor gratuito de Vercel responde en modo ligero sin montar los pesos GGUF en RAM; para inferencia neuronal completa en 1 hilo CPU, descarga ./models/forna-135m-q4.gguf desde la web o ejecútalo en Python con llama-cpp-python.`;
  }

  return {
    reply: answer,
    note: hasWeights
      ? 'Archivo GGUF detectado en ./models/; se usa respuesta rápida de servidor para cumplir con el límite < 10s del plan gratuito.'
      : 'Pesos binarios no montados en la función serverless gratuita; descarga directa disponible en ./models/forna-135m-q4.gguf.',
  };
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

    if (prompt.length > 4000) {
      return res.status(400).json({
        ok: false,
        error: 'El prompt excede el máximo permitido de 4000 caracteres para el plan gratuito.',
      });
    }

    const singlePath = path.resolve(process.cwd(), './models/forna-135m-q4.gguf');
    const splitPath = path.resolve(process.cwd(), './models/forna-00001-of-00002.gguf');
    const hasWeights = fs.existsSync(singlePath) || fs.existsSync(splitPath);

    const { reply, note } = buildLightweightFornaReply(prompt, hasWeights);

    return res.status(200).json({
      ok: true,
      model: 'Forna (SmolLM2-135M-Instruct Q4)',
      mode: 'serverless-light-fallback',
      prompt,
      reply,
      note,
      weights: {
        presentOnServer: hasWeights,
        downloadPath: './models/forna-135m-q4.gguf',
        splitFallbackPath: './models/forna-00001-of-00002.gguf',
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
        : 'Cuerpo JSON inválido. Envía { "prompt": "tu texto" }.',
    });
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}
