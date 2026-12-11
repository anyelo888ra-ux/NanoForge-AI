<div align="center">
  <img src="./icon.png" alt="NanoForge AI Logo" width="110" onerror="this.style.display='none'">
  <h1>NanoForge AI</h1>
  <p><strong>Suite de IA 100% Client-Side en WebAssembly · 1 Hilo CPU · Sin GPU · &lt; 3GB RAM</strong></p>
  <p>
    <a href="https://nanoforge-ai.vercel.app"><strong>Demo en Vercel</strong></a> ·
    <a href="https://anyelo888ra-ux.github.io/NanoForge-AI/"><strong>GitHub Pages</strong></a> ·
    <a href="https://github.com/anyelo888ra-ux/NanoForge-AI"><strong>Repositorio GitHub</strong></a>
  </p>
  <p>
    <strong>Modelos oficiales en Hugging Face:</strong><br>
    <a href="https://huggingface.co/c00lkiddv2yt/forna">c00lkiddv2yt/forna (SmolLM2-135M)</a> ·
    <a href="https://huggingface.co/c00lkiddv2yt/naninito-img">c00lkiddv2yt/naninito-img (Tiny-SD ONNX)</a>
  </p>
</div>

---

**NanoForge AI** es una suite web de inteligencia artificial **100% estática en HTML, CSS y JavaScript puro** acompañada de una **API pública ligera en Node.js** (`/api/`) lista para desplegarse gratis en **GitHub Pages** y **Vercel** sin TypeScript, sin Vite y sin dependencias pesadas.

- **Repositorio oficial:** [https://github.com/anyelo888ra-ux/NanoForge-AI](https://github.com/anyelo888ra-ux/NanoForge-AI)
- **GitHub Pages:** [https://anyelo888ra-ux.github.io/NanoForge-AI/](https://anyelo888ra-ux.github.io/NanoForge-AI/)
- **API Pública (Vercel):** `https://nanoforge-ai.vercel.app/api/`
- **Modelos en Hugging Face:** [Forna](https://huggingface.co/c00lkiddv2yt/forna) · [Naninito-img](https://huggingface.co/c00lkiddv2yt/naninito-img)
- **Perfil de recursos:** `Modo Ultra-Ligero: 1 Hilo CPU | Sin GPU | < 3GB RAM`

---

## Estructura del proyecto

```text
NanoForge-AI/
├── index.html          # Interfaz principal (Chat Forna, Imágenes Naninito-img, API y Código)
├── style.css           # Diseño oscuro (Dark Mode) responsivo en CSS puro
├── app.js              # Motores WebAssembly locales, caché persistente y Demo Canvas
├── package.json        # Manifiesto minimalista (type: module) para Serverless Functions en Vercel
├── README.md           # Documentación completa en español
├── .gitignore          # Exclusiones básicas del sistema
├── api/                # API Pública gratuita en Vercel (Node.js Serverless Functions)
│   ├── status.js       # GET  /api/status -> Estado JSON de Forna y Naninito-img
│   ├── chat.js         # POST /api/chat   -> Respuesta JSON ligera (< 10s)
│   └── image.js        # POST /api/image  -> Generación JSON ligera (< 10s)
└── models/             # Pesos locales autocontenidos
    ├── .gitkeep
    ├── LEEME.txt       # Enlaces oficiales de Hugging Face e instrucciones de renombrado
    ├── forna-135m-q4.gguf      # Modelo SmolLM2-135M-Instruct (o forna-00001-of-00002.gguf)
    └── naninito-img-int8.onnx  # Modelo Tiny-SD / LCM ONNX INT8
```

---

## Modelos locales y límites de rendimiento

1. **Chat — Forna (`./models/forna-135m-q4.gguf`)**
   - Basado en `SmolLM2-135M-Instruct-GGUF` (Q3_K_M `< 95 MB` o Q4_K_M).
   - Se ejecuta en el navegador mediante `@wllama/wllama` configurado estrictamente a **`n_threads: 1`**, **`n_gpu_layers: 0`** y **`n_ctx: 2048`**.
   - Si el archivo supera 100 MB, puedes dividirlo con `llama-gguf-split` en `./models/forna-00001-of-00002.gguf` y NanoForge AI lo detectará automáticamente.
   - Si aún no colocas los pesos en `./models/`, la interfaz muestra un aviso amigable con los pasos de `models/LEEME.txt` sin errores ni bloqueos.

2. **Imágenes — Naninito-img (`./models/naninito-img-int8.onnx`)**
   - Basado en `segmind/tiny-sd` exportado/cuantizado a ONNX INT8.
   - Se ejecuta con `onnxruntime-web` configurado estrictamente a **`ort.env.wasm.numThreads = 1`**.
   - Mientras no exista `./models/naninito-img-int8.onnx`, funciona automáticamente en **Modo Demo Canvas Procedural**.

3. **Caché y rutas relativas (`./`)**
   - Los pesos se guardan en **OPFS**, **Cache API** e **IndexedDB** para evitar recargas repetidas.
   - Todas las rutas utilizan `./` para funcionar sin cambios tanto en `https://anyelo888ra-ux.github.io/NanoForge-AI/` como en la raíz `/` de Vercel.

---

## API Pública en Vercel (`/api/`)

Todos los endpoints incluyen `Access-Control-Allow-Origin: *` y protección de tiempo `< 10s` para el plan gratuito de Vercel:

- `GET https://nanoforge-ai.vercel.app/api/status` — Estado de los modelos y rutas locales.
- `POST https://nanoforge-ai.vercel.app/api/chat` — Recibe `{ "prompt": "..." }` y responde en JSON estructurado con modo ligero y ruta a `./models/forna-135m-q4.gguf`.
- `POST https://nanoforge-ai.vercel.app/api/image` — Recibe `{ "prompt": "..." }` y responde en JSON con imagen SVG ligera y referencia a `./models/naninito-img-int8.onnx`.

### Ejemplo rápido con `curl`

```bash
curl -s -X POST https://nanoforge-ai.vercel.app/api/chat \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Explica qué es NanoForge AI"}'
```

En la pestaña **API y Código** también encontrarás ejemplos completos en `fetch` (JavaScript) y ejecución local en Python (`llama-cpp-python` y `onnxruntime` con 1 hilo).

---

## Despliegue gratuito

### Vercel (Frontend estático + Serverless Functions `/api/`)
1. Importa `anyelo888ra-ux/NanoForge-AI` en [vercel.com](https://vercel.com).
2. En **Framework Preset**, selecciona **Other** (sin comando de build, pues `package.json` no usa Vite ni bundlers).
3. Pulsa **Deploy**. El sitio estático y las rutas `/api/status`, `/api/chat`, `/api/image` quedarán activos automáticamente.

### GitHub Pages (Frontend estático WebAssembly)
1. Sube el proyecto a la rama `main` de `https://github.com/anyelo888ra-ux/NanoForge-AI`.
2. Ve a **Settings → Pages → Deploy from a branch**, selecciona `main` y `/ (root)`.
3. Abre `https://anyelo888ra-ux.github.io/NanoForge-AI/`.

---

## Licencia y Créditos

El código fuente de **NanoForge AI** se distribuye bajo la **Licencia MIT** (consulta el archivo [`LICENSE`](./LICENSE)).

- **Forna:** basado en la arquitectura ultraligera **SmolLM2-135M** ejecutada mediante `@wllama/wllama` (`llama.cpp` en WebAssembly).
- **Naninito-img:** basado en la arquitectura ultraligera **Tiny-SD ONNX** ejecutada mediante `onnxruntime-web` (WebAssembly).

