import { describe, expect, it } from 'vitest';
import { mapClaudeModels, mapCodexModels, sameModelCatalog } from './modelCatalog';

describe('mapClaudeModels', () => {
  it('names each alias row by the model it resolves to and drops the default row', () => {
    const models = mapClaudeModels([
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok', supportedEffortLevels: ['low', 'high'] },
      { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable', description: 'Fable 5.2 · Most capable · $8/$40 per Mtok' },
    ]);
    expect(models).toEqual([
      { code: 'claude-opus-5-5', value: 'Opus 5.5', description: 'Best for everyday, complex tasks', efforts: ['low', 'high'] },
      { code: 'claude-fable-5-2', value: 'Fable 5.2', description: 'Most capable' },
    ]);
  });

  it('falls back to the alias and display name when nothing more is reported', () => {
    expect(mapClaudeModels([
      { value: 'custom-model', displayName: 'Custom', description: 'A gateway model' },
      { value: 'bare', displayName: '' },
    ])).toEqual([
      { code: 'custom-model', value: 'Custom', description: 'A gateway model' },
      { code: 'bare', value: 'bare', description: null },
    ]);
  });

  it('leads with the model the default row points at', () => {
    expect(mapClaudeModels([
      { value: 'default', resolvedModel: 'claude-fable-5-2', displayName: 'Default', description: 'x' },
      { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6 · a' },
      { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable', description: 'Fable 5.2 · b' },
    ]).map((model) => model.code)).toEqual(['claude-fable-5-2', 'claude-opus-5-6']);
  });

  it('keeps one row per resolved model', () => {
    expect(mapClaudeModels([
      { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6 · a' },
      { value: 'opusplan', resolvedModel: 'claude-opus-5-6', displayName: 'Opus plan', description: 'Opus 5.6 · b' },
    ])).toHaveLength(1);
  });
});

describe('mapCodexModels', () => {
  it('maps visible models with their reasoning efforts', () => {
    expect(mapCodexModels([
      { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', description: 'Fast', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'max' }] },
      { id: 'internal', model: 'internal', displayName: 'Internal', hidden: true },
      { id: 'plain' },
    ])).toEqual([
      { code: 'gpt-6-luna', value: 'GPT-6-Luna', description: 'Fast', efforts: ['low', 'max'] },
      { code: 'plain', value: 'plain', description: null },
    ]);
  });
});

describe('mapCodexModels default', () => {
  it('leads with the model Codex marks as its default', () => {
    expect(mapCodexModels([
      { model: 'a' },
      { model: 'b', isDefault: true },
    ]).map((model) => model.code)).toEqual(['b', 'a']);
  });
});

describe('sameModelCatalog', () => {
  it('ignores detectedAt and treats a missing catalog as empty', () => {
    const claude = [{ code: 'a', value: 'A' }];
    expect(sameModelCatalog({ claude, detectedAt: 1 }, { claude, detectedAt: 2 })).toBe(true);
    expect(sameModelCatalog(undefined, { detectedAt: 2 })).toBe(true);
    expect(sameModelCatalog({ claude, detectedAt: 1 }, { claude: [{ code: 'b', value: 'B' }], detectedAt: 1 })).toBe(false);
  });
});
