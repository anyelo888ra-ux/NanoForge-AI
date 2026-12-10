import fs from 'node:fs';
import path from 'node:path';

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

function inspectFile(relPath) {
  const absPath = path.resolve(process.cwd(), relPath);
  if (!fs.existsSync(absPath)) {
    return { present: false, sizeBytes: 0, path: relPath };
  }
  const stat = fs.statSync(absPath);
  return { present: stat.isFile(), sizeBytes: stat.size, path: relPath };
}

export default async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({
      ok: false,
      error: 'Método no permitido. Usa GET.',
    });
  }

  const fornaSingle = inspectFile('./models/forna-135m-q4.gguf');
  const fornaSplit = inspectFile('./models/forna-00001-of-00002.gguf');
  const naninito = inspectFile('./models/naninito-img-int8.onnx');

  return res.status(200).json({
    ok: true,
    service: 'NanoForge AI Public API',
    runtime: 'Vercel Serverless Node.js',
    constraints: {
      mode: 'Modo Ultra-Ligero: 1 Hilo CPU | Sin GPU | < 3GB RAM',
      threads: 1,
      gpu: false,
      maxRamGB: 3,
      serverlessTimeoutLimitSec: 10,
    },
    models: {
      forna: {
        name: 'Forna (SmolLM2-135M-Instruct GGUF)',
        status: fornaSingle.present || fornaSplit.present ? 'weights-present' : 'browser-or-fallback',
        primaryPath: './models/forna-135m-q4.gguf',
        splitFallbackPath: './models/forna-00001-of-00002.gguf',
        presentOnServer: fornaSingle.present || fornaSplit.present,
        sizeBytes: fornaSingle.present ? fornaSingle.sizeBytes : fornaSplit.sizeBytes,
      },
      naninitoImg: {
        name: 'Naninito-img (Tiny-SD / LCM ONNX INT8)',
        status: naninito.present ? 'weights-present' : 'canvas-or-fallback',
        primaryPath: './models/naninito-img-int8.onnx',
        presentOnServer: naninito.present,
        sizeBytes: naninito.sizeBytes,
      },
    },
    endpoints: {
      status: '/api/status',
      chat: '/api/chat',
      image: '/api/image',
    },
    timestamp: new Date().toISOString(),
  });
}
