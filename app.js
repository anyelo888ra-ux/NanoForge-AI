/**
 * NanoForge AI — Aplicación 100% estática (HTML + CSS + JS puro)
 * Carga los pesos locales directamente desde ./models/ sin depender de URLs externas:
 *  - Chat (Forna): ./models/forna-135m-q4.gguf (respaldo automático: ./models/forna-00001-of-00002.gguf)
 *  - Imágenes (Naninito-img): ./models/naninito-img-int8.onnx (+ Demo Canvas cuando no existe)
 *  - Compatible con GitHub Pages (/NanoForge-AI/) y Vercel (/) mediante rutas relativas ./
 */

const CONFIG = {
  REPO_URL: 'https://github.com/anyelo888ra-ux/NanoForge-AI',
  VERCEL_API_BASE: 'https://nanoforge-ai.vercel.app/api',

  // Rutas exactas dentro de ./models/
  FORNA_SINGLE_PATH: './models/forna-135m-q4.gguf',
  FORNA_SPLIT_CANDIDATES: [
    './models/forna-00001-of-00002.gguf',
    './models/forna-00001-of-00003.gguf',
  ],
  ONNX_MODEL_PATH: './models/naninito-img-int8.onnx',

  // Rutas relativas opcionales por si se alojan los binarios .wasm en ./wasm/
  LOCAL_WLLAMA_WASM: './wasm/wllama.wasm',
  LOCAL_ORT_WASM_DIR: './wasm/',

  // Respaldos ESM/WASM oficiales cuando no existe ./wasm/ local
  WLLAMA_ESM_URL: 'https://cdn.jsdelivr.net/npm/@wllama/wllama@4.0.0/esm/index.js',
  WLLAMA_CDN_CONFIG_URL: 'https://cdn.jsdelivr.net/npm/@wllama/wllama@4.0.0/esm/wasm-from-cdn.js',
  ORT_ESM_URL: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.wasm.min.mjs',
  ORT_CDN_WASM_DIR: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/',

  ONNX_CACHE_NAME: 'nanoforge-onnx-local-v1',
  IDB_NAME: 'nanoforge_ai_local_db',
  IDB_STORE: 'model_metadata',
};

const state = {
  activeTab: 'chat',
  activeCodeTab: 'fetch-vercel',

  // Estado Forna (Wllama)
  wllama: null,
  fornaResolvedPath: CONFIG.FORNA_SINGLE_PATH,
  fornaLoadedUrl: null,
  fornaLoading: false,
  fornaGenerating: false,
  fornaAbortController: null,
  chatHistory: [],

  // Estado Naninito-img (ONNX + Demo Canvas)
  ort: null,
  onnxSession: null,
  onnxLoadedUrl: null,
  onnxLoading: false,
  imageGenerating: false,
  imageHistory: [],
  hasRenderedImage: false,
};

// ============================================================================
// Resolución segura de rutas relativas y verificación sin bloqueos ni errores
// ============================================================================
function resolveRelativeUrl(relPath) {
  return new URL(relPath, document.baseURI).href;
}

async function checkBinaryExists(relPath, timeoutMs = 3500) {
  const fullUrl = resolveRelativeUrl(relPath);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(fullUrl, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    // Evitar falsos positivos si un fallback SPA responde HTML 200
    if (contentType.includes('text/html')) return false;
    const length = parseInt(res.headers.get('content-length') || '0', 10);
    if (Number.isFinite(length) && length > 0 && length < 1024) return false;
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveWllamaWasmPaths() {
  const hasLocalWasm = await checkBinaryExists(CONFIG.LOCAL_WLLAMA_WASM, 1500);
  if (hasLocalWasm) {
    return {
      default: resolveRelativeUrl(CONFIG.LOCAL_WLLAMA_WASM),
    };
  }
  const wasmCdnModule = await import(CONFIG.WLLAMA_CDN_CONFIG_URL);
  return wasmCdnModule.default;
}

async function resolveOrtWasmDir() {
  const hasBaseWasm = await checkBinaryExists(`${CONFIG.LOCAL_ORT_WASM_DIR}ort-wasm.wasm`, 1500);
  if (hasBaseWasm) {
    return resolveRelativeUrl(CONFIG.LOCAL_ORT_WASM_DIR);
  }
  return CONFIG.ORT_CDN_WASM_DIR;
}

async function discoverLocalFornaPath() {
  // Si el archivo ya está en caché local (IndexedDB), devolver su ruta registrada primero
  const singleUrl = resolveRelativeUrl(CONFIG.FORNA_SINGLE_PATH);
  if (await checkBinaryExists(CONFIG.FORNA_SINGLE_PATH)) {
    return CONFIG.FORNA_SINGLE_PATH;
  }
  const singleCached = await getModelMeta(`forna:${singleUrl}`);
  if (singleCached && singleCached.sizeBytes > 0) {
    // Validar si el archivo sigue accesible antes de asumirlo
    return null;
  }
  for (const shardPath of CONFIG.FORNA_SPLIT_CANDIDATES) {
    if (await checkBinaryExists(shardPath)) {
      return shardPath;
    }
  }
  return null;
}

// ============================================================================
// Utilidades de IndexedDB, Cache API y formato
// ============================================================================
function formatMB(bytes) {
  if (!bytes || bytes <= 0) return '0.0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function openMetadataDB() {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) {
      resolve(null);
      return;
    }
    try {
      const request = indexedDB.open(CONFIG.IDB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(CONFIG.IDB_STORE)) {
          db.createObjectStore(CONFIG.IDB_STORE, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveModelMeta(key, meta) {
  try {
    const db = await openMetadataDB();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(CONFIG.IDB_STORE, 'readwrite');
      tx.objectStore(CONFIG.IDB_STORE).put({ key, ...meta, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignorar en modo privado estricto
  }
}

async function getModelMeta(key) {
  try {
    const db = await openMetadataDB();
    if (!db) return null;
    return await new Promise((resolve) => {
      const tx = db.transaction(CONFIG.IDB_STORE, 'readonly');
      const req = tx.objectStore(CONFIG.IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function clearAllBrowserCaches() {
  if ('caches' in window) {
    await caches.delete(CONFIG.ONNX_CACHE_NAME).catch(() => {});
  }
  try {
    const db = await openMetadataDB();
    if (db) {
      await new Promise((resolve) => {
        const tx = db.transaction(CONFIG.IDB_STORE, 'readwrite');
        tx.objectStore(CONFIG.IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  } catch {
    // Ignorar
  }
  if (navigator.storage && typeof navigator.storage.getDirectory === 'function') {
    try {
      const root = await navigator.storage.getDirectory();
      for await (const [name] of root.entries()) {
        if (name.toLowerCase().includes('wllama') || name.toLowerCase().includes('cache')) {
          await root.removeEntry(name, { recursive: true });
        }
      }
    } catch {
      // Ignorar errores OPFS
    }
  }
}

async function refreshCacheSummary() {
  const summaryEl = document.getElementById('runtime-cache-summary');
  const fornaBadgeEl = document.getElementById('forna-cache-badge');
  const onnxBadgeEl = document.getElementById('onnx-cache-badge');

  const fornaFullUrl = resolveRelativeUrl(state.fornaResolvedPath || CONFIG.FORNA_SINGLE_PATH);
  const onnxFullUrl = resolveRelativeUrl(CONFIG.ONNX_MODEL_PATH);

  const fornaMeta = await getModelMeta(`forna:${fornaFullUrl}`);
  let onnxCached = false;
  if ('caches' in window) {
    try {
      const cache = await caches.open(CONFIG.ONNX_CACHE_NAME);
      const match = await cache.match(onnxFullUrl);
      onnxCached = Boolean(match);
    } catch {
      onnxCached = false;
    }
  }

  const cacheParts = [];
  if (fornaMeta && fornaMeta.sizeBytes) {
    fornaBadgeEl.textContent = `En caché local (${formatMB(fornaMeta.sizeBytes)})`;
    cacheParts.push(`Forna en caché (${formatMB(fornaMeta.sizeBytes)})`);
  } else {
    fornaBadgeEl.textContent = 'Caché: sin guardar';
  }

  if (onnxCached) {
    const onnxMeta = await getModelMeta(`onnx:${onnxFullUrl}`);
    const sizeText = onnxMeta?.sizeBytes ? ` (${formatMB(onnxMeta.sizeBytes)})` : '';
    onnxBadgeEl.textContent = `Cache API lista${sizeText} · numThreads = 1`;
    cacheParts.push(`ONNX en caché${sizeText}`);
  } else {
    onnxBadgeEl.textContent = 'ort.env.wasm.numThreads = 1';
  }

  summaryEl.textContent =
    cacheParts.length > 0 ? cacheParts.join(' · ') : 'Sin modelos en caché aún';
}

// ============================================================================
// Navegación por pestañas
// ============================================================================
function initTabs() {
  const tabButtons = document.querySelectorAll('.nav-tab');
  const panels = {
    chat: document.getElementById('panel-chat'),
    images: document.getElementById('panel-images'),
    api: document.getElementById('panel-api'),
  };

  function switchTab(target) {
    state.activeTab = target;
    tabButtons.forEach((btn) => {
      const isMatch = btn.dataset.tab === target;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });
    Object.entries(panels).forEach(([key, panel]) => {
      const show = key === target;
      panel.hidden = !show;
      panel.classList.toggle('is-active', show);
    });
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    switchTab('chat');
  });
}

// ============================================================================
// Motor 1: Chat (Forna) desde ./models/forna-135m-q4.gguf o fragmentos divididos
// ============================================================================
function setFornaStatus(text, mode = 'idle', pct = null, bytesText = null) {
  const label = document.getElementById('forna-status-label');
  const pctEl = document.getElementById('forna-progress-pct');
  const fillEl = document.getElementById('forna-progress-fill');
  const trackEl = document.getElementById('forna-progress-track');
  const bytesEl = document.getElementById('forna-bytes-label');

  label.textContent = text;
  label.className = 'status-text';
  if (mode === 'ready') label.classList.add('is-ready');
  if (mode === 'loading') label.classList.add('is-loading');
  if (mode === 'error') label.classList.add('is-error');

  if (pct !== null) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    pctEl.textContent = `${clamped}%`;
    fillEl.style.width = `${clamped}%`;
    trackEl.setAttribute('aria-valuenow', String(clamped));
  }
  if (bytesText !== null) {
    bytesEl.textContent = bytesText;
  }
}

async function ensureFornaLoaded(forceReload = false) {
  if (state.wllama && state.fornaLoadedUrl && !forceReload) {
    return { ready: true, reason: 'already-loaded' };
  }

  if (state.fornaLoading) {
    return { ready: false, reason: 'loading' };
  }
  state.fornaLoading = true;

  const loadBtn = document.getElementById('btn-load-forna');
  const detectedPathEl = document.getElementById('forna-detected-path');
  loadBtn.disabled = true;
  loadBtn.textContent = 'Buscando pesos...';

  try {
    setFornaStatus('Verificando ./models/forna-135m-q4.gguf...', 'loading', 5, '0.0 MB / --');

    const localRelPath = await discoverLocalFornaPath();
    if (!localRelPath) {
      // Aviso amigable en pantalla sin bloquear ni generar errores rojos en consola
      detectedPathEl.textContent = './models/forna-135m-q4.gguf (archivo pendiente)';
      setFornaStatus(
        'Modelo pendiente: coloca forna-135m-q4.gguf en ./models/ (ver models/LEEME.txt)',
        'idle',
        0,
        '0.0 MB / 0.0 MB'
      );
      return { ready: false, reason: 'missing-weights' };
    }

    state.fornaResolvedPath = localRelPath;
    detectedPathEl.textContent = localRelPath;
    const modelUrl = resolveRelativeUrl(localRelPath);

    if (state.wllama) {
      setFornaStatus('Liberando sesión anterior...', 'loading', 8);
      await state.wllama.exit().catch(() => {});
      state.wllama = null;
      state.fornaLoadedUrl = null;
    }

    setFornaStatus('Inicializando WebAssembly (1 hilo CPU)...', 'loading', 10);

    const [{ Wllama }, wasmPaths] = await Promise.all([
      import(CONFIG.WLLAMA_ESM_URL),
      resolveWllamaWasmPaths(),
    ]);

    const wllama = new Wllama(wasmPaths, {
      allowOffline: true,
      parallelDownloads: 1,
    });

    let totalBytesRecorded = 0;

    // Carga estricta: n_threads = 1, n_gpu_layers = 0, useCache = true
    await wllama.loadModelFromUrl(modelUrl, {
      n_threads: 1,
      n_ctx: 2048,
      n_batch: 256,
      n_gpu_layers: 0,
      useCache: true,
      progressCallback: ({ loaded, total }) => {
        if (total && total > 0) {
          totalBytesRecorded = total;
          const pct = (loaded / total) * 100;
          setFornaStatus(
            pct >= 99.5 ? 'Montando modelo en RAM...' : 'Cargando modelo local / caché...',
            'loading',
            pct,
            `${formatMB(loaded)} / ${formatMB(total)}`
          );
        } else {
          setFornaStatus('Leyendo archivo GGUF local...', 'loading', 50, `${formatMB(loaded)} / --`);
        }
      },
    });

    state.wllama = wllama;
    state.fornaLoadedUrl = modelUrl;

    await saveModelMeta(`forna:${modelUrl}`, {
      sizeBytes: totalBytesRecorded,
      path: localRelPath,
    });
    await refreshCacheSummary();

    setFornaStatus(
      'Forna listo (1 hilo CPU)',
      'ready',
      100,
      totalBytesRecorded ? `${formatMB(totalBytesRecorded)} cargados` : 'Cargado en memoria'
    );
    return { ready: true, reason: 'loaded' };
  } catch (err) {
    setFornaStatus(
      `No se pudo iniciar Forna (${err?.message || 'verifica ./models/forna-135m-q4.gguf'})`,
      'idle',
      0,
      '0.0 MB / 0.0 MB'
    );
    return { ready: false, reason: 'load-failed' };
  } finally {
    state.fornaLoading = false;
    loadBtn.disabled = false;
    loadBtn.textContent = 'Recargar Forna local';
  }
}

function cleanResidualTags(text) {
  if (!text) return '';
  return text
    .replace(/<\|im_end\|>/gi, '')
    .replace(/<\|im_start\|>/gi, '')
    .replace(/<\|endoftext\|>/gi, '')
    .replace(/<\|[^>]+?\|>/g, '')
    .replace(/^\s*(?:assistant|user)\s*:?\s*/gi, '')
    .replace(/(?:<\|im_end\|>|<\|im_start\|>|\bassistant\b|\buser\b)\s*$/gi, '')
    .replace(/<\|im_start\|>\s*(?:assistant|user)/gi, '')
    .replace(/<\|im_end\|>\s*(?:assistant|user)/gi, '')
    .trimStart();
}

function appendMessage(role, content) {
  const container = document.getElementById('chat-messages');
  const emptyState = document.getElementById('chat-empty-state');
  if (emptyState) emptyState.classList.add('is-hidden');

  const row = document.createElement('div');
  row.className = `msg-row ${role === 'user' ? 'is-user' : 'is-assistant'}`;

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const now = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  meta.textContent = `${role === 'user' ? 'Tú' : 'Forna'} · ${now}`;

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.textContent = content;

  row.appendChild(meta);
  row.appendChild(bubble);
  container.appendChild(row);
  container.scrollTop = container.scrollHeight;

  return { row, bubble, meta };
}

async function handleChatSubmit(promptOverride = null) {
  if (state.fornaGenerating) return;

  const inputEl = document.getElementById('chat-input');
  const userText = (promptOverride !== null ? promptOverride : inputEl.value).trim();
  if (!userText) return;

  if (promptOverride === null) {
    inputEl.value = '';
  }

  const check = await ensureFornaLoaded(false);
  if (!check.ready) {
    appendMessage('user', userText);
    appendMessage(
      'assistant',
      'Aviso: todavía no se ha colocado el archivo ./models/forna-135m-q4.gguf (o sus partes divididas ./models/forna-00001-of-00002.gguf) en el repositorio.\n\nRevisa models/LEEME.txt para ver el enlace de descarga de SmolLM2-135M-Instruct-GGUF en Hugging Face y guárdalo con ese nombre en la carpeta models/. Luego pulsa «Recargar Forna local».'
    );
    document.getElementById('chat-speed-stat').textContent = 'Esperando archivo ./models/forna-135m-q4.gguf';
    return;
  }

  appendMessage('user', userText);
  state.chatHistory.push({ role: 'user', content: userText });

  // 1. Plantilla ChatML obligatoria para SmolLM2-Instruct
  // 4. Contexto corto sin saturación: únicamente mensaje de sistema y pregunta actual (o máximo el último intercambio)
  const systemPrompt =
    '<|im_start|>system\nEres Forna, una IA ligera creada por NanoForge AI. Responde siempre en español de forma breve, directa y amable.<|im_end|>\n';

  let prompt = '';
  // Si existe un intercambio previo (último usuario y última respuesta), incluirlo brevemente
  if (state.chatHistory.length >= 3) {
    const prevUser = state.chatHistory[state.chatHistory.length - 3];
    const prevBot = state.chatHistory[state.chatHistory.length - 2];
    if (prevUser?.role === 'user' && prevBot?.role === 'assistant') {
      const cleanPrevU = cleanResidualTags(prevUser.content).slice(0, 160);
      const cleanPrevB = cleanResidualTags(prevBot.content).slice(0, 160);
      prompt = `${systemPrompt}<|im_start|>user\n${cleanPrevU}<|im_end|>\n<|im_start|>assistant\n${cleanPrevB}<|im_end|>\n<|im_start|>user\n${userText}<|im_end|>\n<|im_start|>assistant\n`;
    } else {
      prompt = `${systemPrompt}<|im_start|>user\n${userText}<|im_end|>\n<|im_start|>assistant\n`;
    }
  } else {
    prompt = `${systemPrompt}<|im_start|>user\n${userText}<|im_end|>\n<|im_start|>assistant\n`;
  }

  const { bubble } = appendMessage('assistant', 'Pensando...');
  const container = document.getElementById('chat-messages');
  const speedEl = document.getElementById('chat-speed-stat');
  const sendBtn = document.getElementById('btn-send-chat');
  const stopBtn = document.getElementById('btn-stop-chat');

  state.fornaGenerating = true;
  state.fornaAbortController = new AbortController();
  sendBtn.disabled = true;
  stopBtn.classList.remove('is-hidden');
  speedEl.textContent = 'Generando en 1 hilo CPU...';

  const startedAt = performance.now();
  let fullReply = '';
  let chunkCount = 0;

  try {
    // 2. Parámetros anti-bucle estrictos (sampling): temp 0.55, top_p 0.9, top_k 40, penalty_repeat 1.2, penalty_last_n 64, nPredict 100
    // 3. Parada limpia con stopTokens y filtrado de etiquetas residuales
    const completionOptions = {
      prompt,
      stream: true,
      nPredict: 100,
      max_tokens: 100,
      temp: 0.55,
      temperature: 0.55,
      top_p: 0.9,
      top_k: 40,
      penalty_repeat: 1.2,
      penalty_last_n: 64,
      stop: ['<|im_end|>', '<|im_start|>', '<|endoftext|>'],
      stopTokens: ['<|im_end|>', '<|im_start|>', '<|endoftext|>'],
      abortSignal: state.fornaAbortController.signal,
      sampling: {
        temp: 0.55,
        top_p: 0.9,
        top_k: 40,
        penalty_repeat: 1.2,
        penalty_last_n: 64,
      },
    };

    const stream = typeof state.wllama.createCompletion === 'function'
      ? await state.wllama.createCompletion(completionOptions)
      : await state.wllama.createChatCompletion({
          messages: [
            { role: 'system', content: 'Eres Forna, una IA ligera creada por NanoForge AI. Responde siempre en español de forma breve, directa y amable.' },
            { role: 'user', content: userText }
          ],
          stream: true,
          max_tokens: 100,
          temperature: 0.55,
          top_p: 0.9,
          abortSignal: state.fornaAbortController.signal,
        });

    for await (const chunk of stream) {
      const piece = chunk?.choices?.[0]?.text ?? chunk?.choices?.[0]?.delta?.content ?? '';
      if (piece) {
        fullReply += piece;
        chunkCount += 1;

        // 3. Parada limpia si el modelo emite token de cierre
        const stopEndIdx = fullReply.indexOf('<|im_end|>');
        const stopStartIdx = fullReply.indexOf('<|im_start|>');
        let cutIdx = -1;
        if (stopEndIdx !== -1 && stopStartIdx !== -1) {
          cutIdx = Math.min(stopEndIdx, stopStartIdx);
        } else if (stopEndIdx !== -1) {
          cutIdx = stopEndIdx;
        } else if (stopStartIdx !== -1) {
          cutIdx = stopStartIdx;
        }

        if (cutIdx !== -1) {
          fullReply = fullReply.slice(0, cutIdx);
          bubble.textContent = cleanResidualTags(fullReply);
          container.scrollTop = container.scrollHeight;
          break;
        }

        bubble.textContent = cleanResidualTags(fullReply);
        container.scrollTop = container.scrollHeight;
      }
    }

    fullReply = cleanResidualTags(fullReply).trim();
    if (!fullReply) {
      fullReply = 'Hola, ¿en qué te puedo orientar hoy?';
    }
    bubble.textContent = fullReply;

    state.chatHistory.push({ role: 'assistant', content: fullReply });
    const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
    const tps = (chunkCount / elapsedSec).toFixed(1);
    speedEl.textContent = `${chunkCount} tokens · ${tps} tok/s · ${elapsedSec.toFixed(1)}s`;
  } catch (err) {
    if (err?.name === 'AbortError') {
      speedEl.textContent = 'Generación detenida por el usuario';
      if (fullReply.trim()) {
        state.chatHistory.push({ role: 'assistant', content: cleanResidualTags(fullReply).trim() });
      }
    } else {
      bubble.textContent = `No se pudo completar la inferencia: ${err?.message || 'error inesperado'}`;
      speedEl.textContent = 'Inferencia interrumpida';
    }
  } finally {
    state.fornaGenerating = false;
    state.fornaAbortController = null;
    sendBtn.disabled = false;
    stopBtn.classList.add('is-hidden');
  }
}

function initChatPanel() {
  document.getElementById('btn-load-forna').addEventListener('click', () => {
    ensureFornaLoaded(true);
  });

  const tempInput = document.getElementById('forna-temp');
  const tempVal = document.getElementById('forna-temp-val');
  if (tempInput && tempVal) {
    tempInput.addEventListener('input', () => {
      tempVal.textContent = tempInput.value;
    });
  }

  document.getElementById('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleChatSubmit();
  });

  document.getElementById('chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleChatSubmit();
    }
  });

  document.getElementById('btn-stop-chat').addEventListener('click', () => {
    if (state.fornaAbortController) {
      state.fornaAbortController.abort();
    }
  });

  const clearChatAction = () => {
    if (state.fornaAbortController) {
      state.fornaAbortController.abort();
    }
    state.chatHistory = [];
    const container = document.getElementById('chat-messages');
    const emptyState = document.getElementById('chat-empty-state');
    Array.from(container.children).forEach((child) => {
      if (child !== emptyState) child.remove();
    });
    if (emptyState) emptyState.classList.remove('is-hidden');
    document.getElementById('chat-speed-stat').textContent = 'Conversación reiniciada';
  };

  const clearBtn = document.getElementById('btn-clear-chat');
  if (clearBtn) clearBtn.addEventListener('click', clearChatAction);
  const clearSidebarBtn = document.getElementById('btn-clear-chat-sidebar');
  if (clearSidebarBtn) clearSidebarBtn.addEventListener('click', clearChatAction);

  document.querySelectorAll('.starter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleChatSubmit(btn.dataset.prompt);
    });
  });
}

// ============================================================================
// Motor 2: Imágenes (Naninito-img) desde ./models/naninito-img-int8.onnx + Demo
// ============================================================================
function setOnnxStatus(text, mode = 'idle', pct = null, bytesText = null) {
  const label = document.getElementById('onnx-status-label');
  const pctEl = document.getElementById('onnx-progress-pct');
  const fillEl = document.getElementById('onnx-progress-fill');
  const trackEl = document.getElementById('onnx-progress-track');
  const bytesEl = document.getElementById('onnx-bytes-label');

  label.textContent = text;
  label.className = 'status-text';
  if (mode === 'ready') label.classList.add('is-ready');
  if (mode === 'loading') label.classList.add('is-loading');
  if (mode === 'error') label.classList.add('is-error');

  if (pct !== null) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    pctEl.textContent = `${clamped}%`;
    fillEl.style.width = `${clamped}%`;
    trackEl.setAttribute('aria-valuenow', String(clamped));
  }
  if (bytesText !== null) {
    bytesEl.textContent = bytesText;
  }
}

async function fetchWithCacheAndProgress(url, cacheName, onProgress) {
  if ('caches' in window) {
    const cache = await caches.open(cacheName);
    const cachedResponse = await cache.match(url);
    if (cachedResponse) {
      const buf = await cachedResponse.arrayBuffer();
      onProgress(buf.byteLength, buf.byteLength, true);
      return buf;
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} al leer ${url}`);
  }

  const contentLength = parseInt(response.headers.get('Content-Length') || '0', 10);
  if (!response.body) {
    const buf = await response.arrayBuffer();
    if ('caches' in window) {
      const cache = await caches.open(cacheName);
      await cache.put(url, new Response(buf));
    }
    onProgress(buf.byteLength, buf.byteLength, false);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, contentLength || loaded, false);
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if ('caches' in window) {
    const cache = await caches.open(cacheName);
    await cache.put(
      url,
      new Response(combined.buffer, {
        headers: { 'Content-Type': 'application/octet-stream' },
      })
    );
  }

  return combined.buffer;
}

async function ensureOnnxRuntime() {
  if (state.ort) return state.ort;
  const ortModule = await import(CONFIG.ORT_ESM_URL);
  const ort = ortModule.default || ortModule;

  // Configuración estricta: 1 hilo CPU en modo WebAssembly
  ort.env.wasm.wasmPaths = await resolveOrtWasmDir();
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;

  state.ort = ort;
  return ort;
}

async function loadLocalOnnxModel() {
  if (state.onnxLoading) return;
  state.onnxLoading = true;

  const loadBtn = document.getElementById('btn-load-onnx');
  const pathEl = document.getElementById('onnx-detected-path');
  loadBtn.disabled = true;
  loadBtn.textContent = 'Buscando...';

  try {
    setOnnxStatus('Verificando ./models/naninito-img-int8.onnx...', 'loading', 5, '0.0 MB / --');

    const exists = await checkBinaryExists(CONFIG.ONNX_MODEL_PATH);
    if (!exists) {
      state.onnxSession = null;
      state.onnxLoadedUrl = null;
      pathEl.textContent = './models/naninito-img-int8.onnx (pendiente · Modo Demo activo)';
      setOnnxStatus('Archivo .onnx pendiente · Modo Demo Canvas listo', 'idle', 0, '0.0 MB / 0.0 MB');
      document.getElementById('image-engine-mode').textContent = 'Motor: Demo Canvas Procedural';
      return;
    }

    pathEl.textContent = CONFIG.ONNX_MODEL_PATH;
    const modelUrl = resolveRelativeUrl(CONFIG.ONNX_MODEL_PATH);

    const ort = await ensureOnnxRuntime();
    let modelSize = 0;

    const buffer = await fetchWithCacheAndProgress(
      modelUrl,
      CONFIG.ONNX_CACHE_NAME,
      (loaded, total, fromCache) => {
        modelSize = total;
        const pct = total > 0 ? (loaded / total) * 100 : 50;
        setOnnxStatus(
          fromCache ? 'Leyendo .onnx desde Cache API...' : 'Cargando ./models/naninito-img-int8.onnx...',
          'loading',
          pct,
          `${formatMB(loaded)} / ${formatMB(total)}`
        );
      }
    );

    setOnnxStatus('Creando sesión WASM (numThreads = 1)...', 'loading', 96);

    if (state.onnxSession && typeof state.onnxSession.release === 'function') {
      await state.onnxSession.release().catch(() => {});
    }

    state.onnxSession = await ort.InferenceSession.create(buffer, {
      executionProviders: ['wasm'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    state.onnxLoadedUrl = modelUrl;

    await saveModelMeta(`onnx:${modelUrl}`, {
      sizeBytes: modelSize,
      path: CONFIG.ONNX_MODEL_PATH,
    });
    await refreshCacheSummary();

    setOnnxStatus('Naninito-img ONNX listo (1 hilo)', 'ready', 100, `${formatMB(modelSize)} en caché`);
    document.getElementById('image-engine-mode').textContent =
      `Motor: ONNX Runtime WASM (${state.onnxSession.inputNames.join(', ') || 'tensor'})`;
  } catch (err) {
    state.onnxSession = null;
    state.onnxLoadedUrl = null;
    setOnnxStatus(
      `Modo Demo Canvas activo (${err?.message || 'ONNX no inicializado'})`,
      'idle',
      0,
      '0.0 MB / 0.0 MB'
    );
    document.getElementById('image-engine-mode').textContent = 'Motor: Demo Canvas Procedural';
  } finally {
    state.onnxLoading = false;
    loadBtn.disabled = false;
    loadBtn.textContent = 'Recargar .onnx local';
  }
}

function createSeededRng(seed) {
  let s = (Number(seed) || 1) >>> 0;
  return function next() {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hashPrompt(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickPaletteFromPrompt(prompt, rng) {
  const p = prompt.toLowerCase();
  if (p.includes('espacio') || p.includes('cosmos') || p.includes('galaxia') || p.includes('luna')) {
    return { skyTop: '#060814', skyBot: '#1b1638', glow: '#f59e0b', accent: '#60a5fa', ground: '#0b0e1c' };
  }
  if (p.includes('bosque') || p.includes('selva') || p.includes('verde') || p.includes('naturaleza')) {
    return { skyTop: '#0c1b18', skyBot: '#1f3b32', glow: '#a7f3d0', accent: '#34d399', ground: '#07130f' };
  }
  if (p.includes('mar') || p.includes('océano') || p.includes('lago') || p.includes('agua')) {
    return { skyTop: '#0a1424', skyBot: '#1d3654', glow: '#f59e0b', accent: '#38bdf8', ground: '#081726' };
  }
  if (p.includes('neón') || p.includes('ciudad') || p.includes('futur') || p.includes('ciber')) {
    return { skyTop: '#0d0c1d', skyBot: '#24183d', glow: '#f43f5e', accent: '#22d3ee', ground: '#090912' };
  }
  const warmShift = Math.floor(rng() * 20);
  return {
    skyTop: `rgb(${14 + warmShift}, 16, 28)`,
    skyBot: `rgb(${48 + warmShift}, 30, 26)`,
    glow: '#f59e0b',
    accent: '#fb923c',
    ground: '#0a0b10',
  };
}

async function runOnnxInferenceToCanvas(canvas, prompt, seed, size) {
  const ort = await ensureOnnxRuntime();
  const session = state.onnxSession;
  const rng = createSeededRng(seed ^ hashPrompt(prompt));

  const feeds = {};
  for (const name of session.inputNames) {
    const meta = session.inputMetadata?.[name];
    const dims = (meta?.dimensions || [1, 4, 32, 32]).map((d) => (typeof d === 'number' && d > 0 ? d : 1));
    const total = dims.reduce((a, b) => a * b, 1);

    if (meta?.type === 'int64' || name.toLowerCase().includes('timestep') || name.toLowerCase().includes('input_ids')) {
      const data = new BigInt64Array(total);
      for (let i = 0; i < total; i += 1) {
        data[i] = BigInt(Math.floor(rng() * 1000));
      }
      feeds[name] = new ort.Tensor('int64', data, dims);
    } else {
      const data = new Float32Array(total);
      for (let i = 0; i < total; i += 1) {
        const u1 = Math.max(1e-6, rng());
        const u2 = rng();
        data[i] = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
      }
      feeds[name] = new ort.Tensor('float32', data, dims);
    }
  }

  const results = await session.run(feeds);
  const firstOutput = results[session.outputNames[0]];
  const tensorData = firstOutput.data;
  const dims = firstOutput.dims;

  const outH = dims.length === 4 ? (dims[1] <= 4 ? dims[2] : dims[1]) : size;
  const outW = dims.length === 4 ? (dims[1] <= 4 ? dims[3] : dims[2]) : size;
  const isCHW = dims.length === 4 && dims[1] <= 4;

  const offscreen = document.createElement('canvas');
  offscreen.width = outW;
  offscreen.height = outH;
  const offCtx = offscreen.getContext('2d');
  const imgData = offCtx.createImageData(outW, outH);

  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      const px = (y * outW + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const idx = isCHW
          ? c * outH * outW + y * outW + x
          : (y * outW + x) * 3 + c;
        let val = Number(tensorData[idx] ?? 0);
        if (val < 0) val = (val + 1) * 0.5;
        imgData.data[px + c] = Math.max(0, Math.min(255, Math.round(val * 255)));
      }
      imgData.data[px + 3] = 255;
    }
  }

  offCtx.putImageData(imgData, 0, 0);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(offscreen, 0, 0, canvas.width, canvas.height);
}

async function runDemoCanvasGeneration(canvas, prompt, seed, steps) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const rng = createSeededRng(seed ^ hashPrompt(prompt));
  const palette = pickPaletteFromPrompt(prompt, rng);

  for (let step = 1; step <= steps; step += 1) {
    const progress = step / steps;

    const skyGrad = ctx.createLinearGradient(0, 0, 0, h * 0.72);
    skyGrad.addColorStop(0, palette.skyTop);
    skyGrad.addColorStop(1, palette.skyBot);
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    const starRng = createSeededRng(seed + 91);
    for (let i = 0; i < 60; i += 1) {
      const sx = starRng() * w;
      const sy = starRng() * h * 0.55;
      const sr = starRng() * 1.4 + 0.3;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }

    const orbX = w * (0.3 + (seed % 40) / 100);
    const orbY = h * 0.36;
    const orbRadius = w * 0.14;
    const radial = ctx.createRadialGradient(orbX, orbY, orbRadius * 0.1, orbX, orbY, orbRadius * 2.4);
    radial.addColorStop(0, palette.glow);
    radial.addColorStop(0.35, `${palette.accent}66`);
    radial.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = palette.glow;
    ctx.beginPath();
    ctx.arc(orbX, orbY, orbRadius * 0.55, 0, Math.PI * 2);
    ctx.fill();

    const layers = 3;
    for (let layer = 0; layer < layers; layer += 1) {
      const layerRng = createSeededRng(seed + layer * 1337);
      const baseY = h * (0.52 + layer * 0.1);
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 8) {
        const n =
          Math.sin(x * 0.012 + layerRng() * 0.2 + layer) * (24 - layer * 5) +
          Math.cos(x * 0.028 + seed * 0.01) * (14 - layer * 3);
        ctx.lineTo(x, baseY + n);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = layer === layers - 1 ? palette.ground : `rgba(11, 13, 18, ${0.42 + layer * 0.2})`;
      ctx.fill();
    }

    const waterGrad = ctx.createLinearGradient(0, h * 0.72, 0, h);
    waterGrad.addColorStop(0, 'rgba(11, 13, 18, 0.35)');
    waterGrad.addColorStop(1, 'rgba(6, 8, 12, 0.92)');
    ctx.fillStyle = waterGrad;
    ctx.fillRect(0, h * 0.72, w, h * 0.28);

    const shimmerRng = createSeededRng(seed + step * 7);
    ctx.fillStyle = `${palette.glow}38`;
    for (let i = 0; i < 24; i += 1) {
      const ry = h * 0.74 + shimmerRng() * (h * 0.22);
      const rw = 18 + shimmerRng() * (w * 0.18);
      ctx.fillRect(orbX - rw / 2 + (shimmerRng() - 0.5) * 32, ry, rw, 2);
    }

    const noiseAlpha = Math.max(0, (1 - progress) * 0.24);
    if (noiseAlpha > 0.01) {
      ctx.fillStyle = `rgba(255, 255, 255, ${noiseAlpha})`;
      for (let i = 0; i < 400; i += 1) {
        ctx.fillRect(shimmerRng() * w, shimmerRng() * h, 2, 2);
      }
    }

    document.getElementById('image-last-meta').textContent =
      `${w} × ${h} px · Paso ${step}/${steps} · Seed ${seed}`;

    await new Promise((r) => setTimeout(r, 45));
  }
}

function addImageToHistory(dataUrl, prompt, seed, size) {
  state.imageHistory.unshift({ dataUrl, prompt, seed, size });
  state.imageHistory = state.imageHistory.slice(0, 8);

  const strip = document.getElementById('image-history');
  strip.innerHTML = '';

  state.imageHistory.forEach((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gallery-thumb';
    btn.title = `${item.prompt} (Seed ${item.seed})`;

    const img = document.createElement('img');
    img.src = item.dataUrl;
    img.alt = item.prompt;
    btn.appendChild(img);

    btn.addEventListener('click', () => {
      const canvas = document.getElementById('naninito-canvas');
      canvas.width = item.size;
      canvas.height = item.size;
      const ctx = canvas.getContext('2d');
      const previewImg = new Image();
      previewImg.onload = () => {
        ctx.drawImage(previewImg, 0, 0, canvas.width, canvas.height);
        document.getElementById('image-last-meta').textContent =
          `${item.size} × ${item.size} px · Seed ${item.seed}`;
      };
      previewImg.src = item.dataUrl;
    });

    strip.appendChild(btn);
  });
}

function initImagePanel() {
  const stepsInput = document.getElementById('image-steps');
  const stepsVal = document.getElementById('image-steps-val');
  stepsInput.addEventListener('input', () => {
    stepsVal.textContent = stepsInput.value;
  });

  document.getElementById('btn-random-seed').addEventListener('click', () => {
    document.getElementById('image-seed').value = String(Math.floor(Math.random() * 99999));
  });

  document.getElementById('btn-load-onnx').addEventListener('click', loadLocalOnnxModel);

  document.getElementById('btn-use-demo-canvas').addEventListener('click', () => {
    state.onnxSession = null;
    state.onnxLoadedUrl = null;
    setOnnxStatus('Modo Demo Canvas activo', 'idle', 0, 'Sin archivo .onnx cargado');
    document.getElementById('image-engine-mode').textContent = 'Motor: Demo Canvas Procedural';
  });

  document.getElementById('image-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.imageGenerating) return;

    const prompt = document.getElementById('image-prompt').value.trim();
    if (!prompt) return;

    const size = parseInt(document.getElementById('image-size').value, 10) || 512;
    const steps = parseInt(document.getElementById('image-steps').value, 10) || 12;
    const seed = parseInt(document.getElementById('image-seed').value, 10) || 4208;

    const canvas = document.getElementById('naninito-canvas');
    canvas.width = size;
    canvas.height = size;

    document.getElementById('canvas-empty-overlay').classList.add('is-hidden');
    const genBtn = document.getElementById('btn-generate-image');
    const dlBtn = document.getElementById('btn-download-image');
    const dlBtnUnder = document.getElementById('btn-download-image-under');
    genBtn.disabled = true;
    genBtn.textContent = 'Generando...';
    state.imageGenerating = true;

    const startTime = performance.now();

    try {
      if (state.onnxSession) {
        document.getElementById('image-last-meta').textContent =
          `${size} × ${size} px · Ejecutando ONNX WASM (1 hilo)...`;
        await runOnnxInferenceToCanvas(canvas, prompt, seed, size);
      } else {
        await runDemoCanvasGeneration(canvas, prompt, seed, steps);
      }

      const elapsed = ((performance.now() - startTime) / 1000).toFixed(2);
      const engineTag = state.onnxSession ? 'ONNX WASM' : 'Demo Canvas';
      document.getElementById('image-last-meta').textContent =
        `${size} × ${size} px · ${engineTag} · Seed ${seed} · ${elapsed}s`;

      state.hasRenderedImage = true;
      if (dlBtn) dlBtn.disabled = false;
      if (dlBtnUnder) dlBtnUnder.disabled = false;

      const dataUrl = canvas.toDataURL('image/png');
      addImageToHistory(dataUrl, prompt, seed, size);
    } catch (err) {
      document.getElementById('image-last-meta').textContent =
        `No se pudo generar la imagen: ${err?.message || 'error inesperado'}`;
    } finally {
      state.imageGenerating = false;
      genBtn.disabled = false;
      genBtn.textContent = 'Generar imagen';
    }
  });

  const triggerImageDownload = () => {
    if (!state.hasRenderedImage) return;
    const canvas = document.getElementById('naninito-canvas');
    const link = document.createElement('a');
    link.download = `naninito-img-${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const dlBtn = document.getElementById('btn-download-image');
  if (dlBtn) dlBtn.addEventListener('click', triggerImageDownload);
  const dlBtnUnder = document.getElementById('btn-download-image-under');
  if (dlBtnUnder) dlBtnUnder.addEventListener('click', triggerImageDownload);
}

// ============================================================================
// Motor 3: API y Código (Vercel API pública + Python local en ./models/)
// ============================================================================
function getCodeSnippets() {
  return {
    'fetch-vercel': {
      filename: 'nanoforge-vercel-api.js',
      code: `// Peticiones fetch a la API Pública de NanoForge AI en Vercel
const API_BASE = "${CONFIG.VERCEL_API_BASE}";

// 1. Chat ligero con Forna (POST /api/chat)
async function consultarForna(prompt) {
  const res = await fetch(\`\${API_BASE}/chat\`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt })
  });
  return res.json();
}

// 2. Generación ligera con Naninito-img (POST /api/image)
async function generarConNaninito(prompt) {
  const res = await fetch(\`\${API_BASE}/image\`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, size: 512, seed: 4208 })
  });
  return res.json();
}

// 3. Estado de los modelos (GET /api/status)
async function verEstado() {
  const res = await fetch(\`\${API_BASE}/status\`);
  return res.json();
}

Promise.all([
  verEstado(),
  consultarForna("Explica qué es WebAssembly en una frase."),
  generarConNaninito("Montañas volcánicas al atardecer")
]).then(console.log);`,
    },

    'curl-vercel': {
      filename: 'nanoforge-curl.sh',
      code: `# Consultar estado de los modelos en Vercel
curl -s https://nanoforge-ai.vercel.app/api/status

# Enviar prompt a Forna (POST /api/chat)
curl -s -X POST https://nanoforge-ai.vercel.app/api/chat \\
  -H "Content-Type: application/json" \\
  -d '{"prompt": "Resume qué es NanoForge AI en dos líneas."}'

# Generar imagen con Naninito-img (POST /api/image)
curl -s -X POST https://nanoforge-ai.vercel.app/api/image \\
  -H "Content-Type: application/json" \\
  -d '{"prompt": "Paisaje espacial con anillo dorado", "size": 512, "seed": 4208}'`,
    },

    'py-forna': {
      filename: 'forna_local.py',
      code: `# Ejecutar Forna localmente en Python usando ./models/forna-135m-q4.gguf
# Requisitos: pip install llama-cpp-python
from llama_cpp import Llama

# Si usas fragmentos divididos en GitHub, apunta a ./models/forna-00001-of-00002.gguf
MODEL_PATH = "./models/forna-135m-q4.gguf"

llm = Llama(
    model_path=MODEL_PATH,
    n_threads=1,          # Límite estricto: 1 hilo lógico de CPU
    n_threads_batch=1,
    n_gpu_layers=0,       # Sin GPU
    n_ctx=2048,
    verbose=False,
)

respuesta = llm.create_chat_completion(
    messages=[
        {"role": "system", "content": "Eres Forna, una IA ligera creada por NanoForge AI. Responde siempre en español de forma breve, directa y amable."},
        {"role": "user", "content": "Explica qué ventajas tiene ejecutar IA en 1 hilo de CPU."},
    ],
    max_tokens=100,
    temperature=0.55,
    top_p=0.9,
    repeat_penalty=1.2,
)

print(respuesta["choices"][0]["message"]["content"])`,
    },

    'py-naninito': {
      filename: 'naninito_local.py',
      code: `# Ejecutar Naninito-img localmente en Python usando ./models/naninito-img-int8.onnx
# Requisitos: pip install onnxruntime numpy pillow
import numpy as np
import onnxruntime as ort
from PIL import Image

opts = ort.SessionOptions()
opts.intra_op_num_threads = 1   # Límite estricto: 1 hilo CPU
opts.inter_op_num_threads = 1

session = ort.InferenceSession(
    "./models/naninito-img-int8.onnx",
    sess_options=opts,
    providers=["CPUExecutionProvider"],
)

input_meta = session.get_inputs()[0]
shape = [d if isinstance(d, int) and d > 0 else 1 for d in input_meta.shape]
rng = np.random.default_rng(4208)
latent = rng.standard_normal(size=shape, dtype=np.float32)

outputs = session.run(None, {input_meta.name: latent})
img_tensor = outputs[0][0]

if img_tensor.shape[0] <= 4:
    img_tensor = np.transpose(img_tensor, (1, 2, 0))

img_norm = np.clip((img_tensor + 1.0) * 0.5, 0.0, 1.0)
Image.fromarray((img_norm * 255).astype(np.uint8)).save("naninito_salida.png")
print("Imagen guardada en naninito_salida.png")`,
    },
  };
}

function renderActiveCodeSnippet() {
  const snippets = getCodeSnippets();
  const current = snippets[state.activeCodeTab] || snippets['fetch-vercel'];

  document.getElementById('code-filename').textContent = current.filename;
  document.getElementById('code-display').textContent = current.code;
}

function initApiPanel() {
  document.querySelectorAll('.code-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeCodeTab = btn.dataset.codeTab;
      document.querySelectorAll('.code-tab').forEach((tab) => {
        tab.classList.toggle('is-active', tab === btn);
      });
      renderActiveCodeSnippet();
    });
  });

  const copyBtn = document.getElementById('btn-copy-code');
  copyBtn.addEventListener('click', async () => {
    const codeText = document.getElementById('code-display').textContent;
    try {
      await navigator.clipboard.writeText(codeText);
      copyBtn.textContent = '¡Copiado!';
      setTimeout(() => {
        copyBtn.textContent = 'Copiar código';
      }, 1800);
    } catch {
      copyBtn.textContent = 'Error al copiar';
    }
  });

  document.getElementById('btn-download-starter').addEventListener('click', () => {
    const snippets = getCodeSnippets();
    const current = snippets[state.activeCodeTab] || snippets['fetch-vercel'];
    const blob = new Blob([current.code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = current.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  renderActiveCodeSnippet();
}

// ============================================================================
// Inicialización global y auto-detección segura de ./models/
// ============================================================================
function initGlobalActions() {
  const clearBtn = document.getElementById('btn-clear-all-cache');
  clearBtn.addEventListener('click', async () => {
    clearBtn.disabled = true;
    clearBtn.textContent = 'Limpiando...';
    await clearAllBrowserCaches();

    if (state.wllama) {
      await state.wllama.exit().catch(() => {});
      state.wllama = null;
      state.fornaLoadedUrl = null;
      setFornaStatus('Caché eliminada · Pulsa Recargar Forna', 'idle', 0, '0.0 MB / 0.0 MB');
    }

    if (state.onnxSession && typeof state.onnxSession.release === 'function') {
      await state.onnxSession.release().catch(() => {});
    }
    state.onnxSession = null;
    state.onnxLoadedUrl = null;
    setOnnxStatus('Caché eliminada · Modo Demo activo', 'idle', 0, '0.0 MB / 0.0 MB');
    document.getElementById('image-engine-mode').textContent = 'Motor: Demo Canvas Procedural';

    await refreshCacheSummary();
    clearBtn.disabled = false;
    clearBtn.textContent = 'Limpiar caché';
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  initTabs();
  initChatPanel();
  initImagePanel();
  initApiPanel();
  initGlobalActions();

  await refreshCacheSummary();
  ensureFornaLoaded(false);
  loadLocalOnnxModel();
});
