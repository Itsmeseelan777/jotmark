/// <reference lib="webworker" />
import { env, pipeline, type TextGenerationPipeline } from '@huggingface/transformers';
import {
  LFM2_MODEL_ID,
  parseLlmExtractionJson,
  type AnalysisChunk,
  type ChunkExtraction,
} from './graphAnalyzer';

interface AnalyzeMessage {
  type: 'analyze';
  chunks: AnalysisChunk[];
}

interface CancelMessage {
  type: 'cancel';
}

type WorkerRequest = AnalyzeMessage | CancelMessage;

interface ProgressItem {
  status?: string;
  file?: string;
  progress?: number;
}

type GpuNavigator = Navigator & {
  gpu?: {
    requestAdapter: () => Promise<{ features?: { has: (name: string) => boolean } } | null>;
  };
};

env.allowLocalModels = false;
env.useBrowserCache = true;

let generatorPromise: Promise<{ generator: TextGenerationPipeline; backend: string }> | null = null;
let cancelRequested = false;

const SYSTEM_PROMPT = [
  'Return data strictly as a valid JSON object matching this exact schema:',
  '{',
  '  "cluster": "Short 1-3 word topic cluster name",',
  '  "summary": "One concise sentence summarizing the note excerpt",',
  '  "entities": [{"label": "Entity or concept name", "type": "concept|project|person|tool|task|tag"}],',
  '  "relations": [{"source": "Entity A", "target": "Entity B", "relation": "uses|relates_to|supports|part_of|blocked_by"}]',
  '}',
  'Include only entities grounded in the provided text. Do not output markdown fences or commentary.',
].join('\n');

async function selectBackend(): Promise<{ device: 'webgpu' | 'wasm'; dtype: 'q4f16' | 'q4' | 'q8'; label: string }> {
  const nav = self.navigator as GpuNavigator;
  if (nav.gpu && typeof nav.gpu.requestAdapter === 'function') {
    try {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) {
        const supportsF16 = adapter.features?.has('shader-f16') ?? false;
        return supportsF16
          ? { device: 'webgpu', dtype: 'q4f16', label: 'WebGPU · q4f16' }
          : { device: 'webgpu', dtype: 'q4', label: 'WebGPU · q4' };
      }
    } catch {
      // Fall through to WASM
    }
  }
  return { device: 'wasm', dtype: 'q8', label: 'WASM · q8' };
}

async function getGenerator(): Promise<{ generator: TextGenerationPipeline; backend: string }> {
  if (!generatorPromise) {
    generatorPromise = (async () => {
      const target = await selectBackend();
      self.postMessage({
        type: 'progress',
        stage: 'loading',
        percent: 5,
        detail: `Initializing ${LFM2_MODEL_ID} (${target.label})…`,
      });

      const loadWith = async (device: 'webgpu' | 'wasm', dtype: 'q4f16' | 'q4' | 'q8', label: string) => {
        const gen = (await pipeline('text-generation', LFM2_MODEL_ID, {
          device,
          dtype,
          progress_callback: (info: ProgressItem) => {
            if (typeof info.progress === 'number') {
              const pct = Math.min(95, Math.max(5, Math.round(info.progress * 0.5)));
              self.postMessage({
                type: 'progress',
                stage: 'downloading',
                percent: pct,
                detail: info.file ? `Loading ${info.file} (${Math.round(info.progress)}%)` : `Loading model (${Math.round(info.progress)}%)`,
              });
            }
          },
        })) as unknown as TextGenerationPipeline;
        return { generator: gen, backend: label };
      };

      try {
        return await loadWith(target.device, target.dtype, target.label);
      } catch {
        // Fallback from WebGPU or q8 to q4 WASM if shader/quant unsupported
        return loadWith('wasm', 'q4', 'WASM · q4');
      }
    })();
  }

  try {
    return await generatorPromise;
  } catch (err) {
    generatorPromise = null;
    throw err;
  }
}

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'cancel') {
    cancelRequested = true;
    return;
  }

  if (msg.type !== 'analyze') return;
  cancelRequested = false;

  try {
    const { generator, backend } = await getGenerator();
    if (cancelRequested) {
      self.postMessage({ type: 'cancelled' });
      return;
    }

    const total = msg.chunks.length;
    const extractions: ChunkExtraction[] = [];

    for (let i = 0; i < total; i++) {
      if (cancelRequested) {
        self.postMessage({ type: 'cancelled' });
        return;
      }

      const chunk = msg.chunks[i];
      const basePercent = 50 + Math.round((i / Math.max(1, total)) * 45);
      self.postMessage({
        type: 'progress',
        stage: 'analyzing',
        percent: basePercent,
        detail: `Reading ${chunk.filename} (${i + 1}/${total})…`,
      });

      const messages = [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `File: ${chunk.filename}\nTitle: ${chunk.title}\n\n${chunk.text}`,
        },
      ];

      const output = (await generator(messages as never, {
        max_new_tokens: 320,
        do_sample: false,
        return_full_text: false,
      } as never)) as Array<{ generated_text?: string | Array<{ role?: string; content?: string }> }>;

      const first = output?.[0]?.generated_text;
      let rawText = '';
      if (typeof first === 'string') {
        rawText = first;
      } else if (Array.isArray(first)) {
        rawText = first[first.length - 1]?.content ?? '';
      }

      const parsed = parseLlmExtractionJson(rawText, chunk.filename);
      if (parsed) {
        extractions.push(parsed);
      }
    }

    self.postMessage({
      type: 'progress',
      stage: 'clustering',
      percent: 98,
      detail: 'Building clusters & GraphML…',
    });

    self.postMessage({
      type: 'result',
      extractions,
      backend,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: 'error', message });
  }
});
