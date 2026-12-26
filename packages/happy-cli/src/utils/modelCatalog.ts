/**
 * Live model catalogs for the machine.
 *
 * The app's model picker used to be a list compiled into the client, so a
 * model the installed Claude Code or Codex already knew stayed invisible until
 * the client was rebuilt. The daemon now asks both harnesses what they offer
 * and publishes the answer in machine metadata (`modelCatalog`); the app
 * prefers it over its built-in list.
 *
 * Neither probe starts a turn: Claude answers from the SDK's initialize
 * handshake, Codex from the app-server's `model/list` request.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import readline from 'node:readline';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { logger } from '@/ui/logger';

export type ModelCatalogEntry = {
  code: string;
  value: string;
  description?: string | null;
  /** Reasoning efforts the model accepts, lowest first. */
  efforts?: string[];
};

export type ModelCatalog = {
  claude?: ModelCatalogEntry[];
  codex?: ModelCatalogEntry[];
  detectedAt: number;
};

const PROBE_TIMEOUT_MS = 45_000;

type ClaudeModelInfo = {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description?: string;
  supportedEffortLevels?: string[];
};

/**
 * Claude Code reports alias rows (`opus`, `fable`, ...) whose description
 * leads with the model the alias currently means: "Opus 5.5 · Best for ...".
 * The picker wants the concrete model, so a row becomes the resolved id named
 * by that leading segment. The `default` row repeats one of the others; the
 * model it points at leads the list, so the first row is Claude's own default.
 */
export function mapClaudeModels(models: ClaudeModelInfo[]): ModelCatalogEntry[] {
  const entries: ModelCatalogEntry[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    if (!model || typeof model.value !== 'string' || model.value === 'default') {
      continue;
    }
    const code = model.resolvedModel?.trim() || model.value;
    if (seen.has(code)) {
      continue;
    }
    seen.add(code);
    const parts = (model.description ?? '').split(' · ').map((part) => part.trim()).filter(Boolean);
    const named = parts.length > 1;
    entries.push({
      code,
      value: named ? parts[0] : (model.displayName || code),
      description: (named ? parts[1] : parts[0]) ?? null,
      ...(Array.isArray(model.supportedEffortLevels) && model.supportedEffortLevels.length > 0
        ? { efforts: model.supportedEffortLevels }
        : {}),
    });
  }
  const defaultCode = models.find((model) => model?.value === 'default')?.resolvedModel?.trim();
  return leadWith(entries, defaultCode);
}

function leadWith(entries: ModelCatalogEntry[], code: string | null | undefined): ModelCatalogEntry[] {
  const index = code ? entries.findIndex((entry) => entry.code === code) : -1;
  if (index <= 0) return entries;
  return [entries[index], ...entries.slice(0, index), ...entries.slice(index + 1)];
}

type CodexModelInfo = {
  id?: string;
  model?: string;
  displayName?: string;
  description?: string | null;
  hidden?: boolean;
  isDefault?: boolean;
  supportedReasoningEfforts?: Array<{ reasoningEffort?: string }>;
};

export function mapCodexModels(models: CodexModelInfo[]): ModelCatalogEntry[] {
  const entries: ModelCatalogEntry[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    const code = model?.model ?? model?.id;
    if (!code || model.hidden || seen.has(code)) {
      continue;
    }
    seen.add(code);
    const efforts = (model.supportedReasoningEfforts ?? [])
      .map((effort) => effort?.reasoningEffort)
      .filter((effort): effort is string => typeof effort === 'string');
    entries.push({
      code,
      value: model.displayName || code,
      description: model.description ?? null,
      ...(efforts.length > 0 ? { efforts } : {}),
    });
  }
  const preferred = models.find((model) => model?.isDefault);
  return leadWith(entries, preferred?.model ?? preferred?.id);
}

export async function discoverClaudeModels(): Promise<ModelCatalogEntry[]> {
  const abort = new AbortController();
  // A prompt that never yields: the handshake happens, no turn is ever sent.
  async function* idle(): AsyncGenerator<never> {
    await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
  }
  const response = sdkQuery({
    prompt: idle(),
    options: {
      cwd: os.homedir(),
      settingSources: ['user'],
      mcpServers: {},
      abortController: abort,
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const models = await Promise.race([
      response.supportedModels(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Claude model probe timed out')), PROBE_TIMEOUT_MS);
      }),
    ]);
    return mapClaudeModels(models as ClaudeModelInfo[]);
  } finally {
    if (timer) clearTimeout(timer);
    abort.abort();
    try {
      response.close();
    } catch {
      // already gone
    }
  }
}

export function discoverCodexModels(): Promise<ModelCatalogEntry[]> {
  return new Promise((resolve, reject) => {
    const child = spawn('codex', ['app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      shell: os.platform() === 'win32',
    });
    const collected: CodexModelInfo[] = [];
    let nextId = 2;
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.kill();
      if (error) reject(error);
      else resolve(mapCodexModels(collected));
    };
    const timer = setTimeout(() => finish(new Error('Codex model probe timed out')), PROBE_TIMEOUT_MS);
    const send = (message: unknown) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const lines = readline.createInterface({ input: child.stdout });
    child.on('error', (error) => finish(error));
    child.on('exit', () => finish(new Error('Codex app-server exited before answering model/list')));
    child.stdin.on('error', () => undefined);
    lines.on('line', (line) => {
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message?.id === 1) {
        if (message.error) {
          finish(new Error(`Codex initialize failed: ${JSON.stringify(message.error)}`));
          return;
        }
        send({ method: 'initialized' });
        send({ id: nextId, method: 'model/list', params: {} });
        return;
      }
      if (message?.id === nextId) {
        if (message.error) {
          finish(new Error(`Codex model/list failed: ${JSON.stringify(message.error)}`));
          return;
        }
        if (Array.isArray(message.result?.data)) {
          collected.push(...message.result.data);
        }
        const cursor = message.result?.nextCursor;
        if (typeof cursor === 'string' && cursor.length > 0 && nextId < 20) {
          nextId += 1;
          send({ id: nextId, method: 'model/list', params: { cursor } });
          return;
        }
        finish(null);
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'happy-model-catalog', title: 'Happy', version: '1' } },
    });
  });
}

/**
 * Ask every installed harness for its models. A harness that fails or reports
 * nothing keeps the entry it had in `previous`, so one bad probe never empties
 * a picker that was already filled.
 */
export async function discoverModelCatalog(
  availability: { claude: boolean; codex: boolean },
  previous?: ModelCatalog | null,
): Promise<ModelCatalog> {
  const probe = async (
    name: 'claude' | 'codex',
    available: boolean,
    discover: () => Promise<ModelCatalogEntry[]>,
  ): Promise<ModelCatalogEntry[] | undefined> => {
    if (!available) return undefined;
    try {
      const models = await discover();
      if (models.length > 0) return models;
      logger.debug(`[MODEL CATALOG] ${name} reported no models`);
    } catch (error) {
      logger.debug(`[MODEL CATALOG] ${name} probe failed:`, error);
    }
    return previous?.[name];
  };
  const [claude, codex] = await Promise.all([
    probe('claude', availability.claude, discoverClaudeModels),
    probe('codex', availability.codex, discoverCodexModels),
  ]);
  return {
    ...(claude ? { claude } : {}),
    ...(codex ? { codex } : {}),
    detectedAt: Date.now(),
  };
}

/** Same models in the same order; `detectedAt` is not part of the comparison. */
export function sameModelCatalog(a: ModelCatalog | null | undefined, b: ModelCatalog | null | undefined): boolean {
  const strip = (catalog: ModelCatalog | null | undefined) => JSON.stringify({
    claude: catalog?.claude ?? null,
    codex: catalog?.codex ?? null,
  });
  return strip(a) === strip(b);
}
