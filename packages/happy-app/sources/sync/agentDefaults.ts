import * as z from 'zod';
import { compareVersionsWithPrerelease, isWellFormedVersion } from '@/utils/versionUtils';

export const agentKeys = ['claude', 'codex', 'gemini', 'openclaw', 'agy'] as const;
export type AgentKey = typeof agentKeys[number];

export const AgentDefaultOverrideSchema = z.object({
    permissionMode: z.string().optional(),
    modelMode: z.string().optional(),
    effortLevel: z.string().optional(),
}).passthrough();

export const AgentDefaultOverridesSchema = z.object({
    claude: AgentDefaultOverrideSchema.optional(),
    codex: AgentDefaultOverrideSchema.optional(),
    gemini: AgentDefaultOverrideSchema.optional(),
    openclaw: AgentDefaultOverrideSchema.optional(),
    agy: AgentDefaultOverrideSchema.optional(),
}).passthrough().default({});

export type AgentDefaultOverride = z.infer<typeof AgentDefaultOverrideSchema>;
export type AgentDefaultOverrides = z.infer<typeof AgentDefaultOverridesSchema>;
export type AgentDefaultField = keyof Pick<AgentDefaultOverride, 'permissionMode' | 'modelMode' | 'effortLevel'>;

export type AgentDefaultConfig = {
    permissionMode: string;
    modelMode: string;
    effortLevel: string | null;
};

const codeAgentDefaults: Record<AgentKey, AgentDefaultConfig> = {
    // Auto is the reviewed everyday mode for both shipped code agents. The
    // old CLI fallback is applied only when a machine version is known below;
    // a user override is kept separate and is never rewritten here.
    claude: { permissionMode: 'auto', modelMode: 'claude-opus-5', effortLevel: 'medium' },
    codex: { permissionMode: 'auto', modelMode: 'gpt-5.6-sol', effortLevel: 'medium' },
    gemini: { permissionMode: 'default', modelMode: 'gemini-2.5-pro', effortLevel: null },
    openclaw: { permissionMode: 'default', modelMode: 'default', effortLevel: null },
    agy: { permissionMode: 'default', modelMode: 'Gemini 3.8 Flash', effortLevel: 'medium' },
};

// `auto` first shipped in happy-cli 1.2.1-beta.2, for Claude and Codex alike.
// Keep this with the code-default resolver so every spawn/send consumer uses
// the same compatibility boundary as the picker catalog.
export const CLI_VERSION_WITH_AUTO = '1.2.1-beta.2';

function resolveCodeDefaultPermissionMode(
    permissionMode: string,
    cliVersion: string | null | undefined,
): string {
    if (permissionMode !== 'auto' || !cliVersion) {
        return permissionMode;
    }
    if (!isWellFormedVersion(cliVersion)) {
        return 'default';
    }
    return compareVersionsWithPrerelease(cliVersion, CLI_VERSION_WITH_AUTO) >= 0
        ? permissionMode
        : 'default';
}

export function normalizeAgentKey(flavor: string | null | undefined): AgentKey {
    if (flavor === 'codex' || flavor === 'gemini' || flavor === 'openclaw' || flavor === 'agy') {
        return flavor;
    }
    return 'claude';
}

export function getCodeAgentDefaults(
    flavor: string | null | undefined,
    cliVersion?: string | null,
): AgentDefaultConfig {
    const defaults = codeAgentDefaults[normalizeAgentKey(flavor)];
    const permissionMode = resolveCodeDefaultPermissionMode(defaults.permissionMode, cliVersion);
    return permissionMode === defaults.permissionMode
        ? defaults
        : { ...defaults, permissionMode };
}

/**
 * Permission keys that were offered once and are no longer accepted, mapped to
 * what they meant. `dontAsk` never passed the CLI's message schema, so it was
 * already dropped on the wire; it is retired here so a saved copy cannot make
 * the composer show one mode while sending another.
 */
const RETIRED_PERMISSION_MODES: Record<string, string> = {
    dontAsk: 'acceptEdits',
};

/**
 * Maps a stored permission mode onto one the CLI still accepts. Applies to
 * flavor-based agents only: a harness that publishes its own catalog owns its
 * codes, and none of them collide with a retired Claude key.
 */
export function retirePermissionMode<T extends string | null | undefined>(mode: T): T | string {
    return mode ? RETIRED_PERMISSION_MODES[mode] ?? mode : mode;
}

export function getAgentDefaultOverride(
    overrides: AgentDefaultOverrides | null | undefined,
    flavor: string | null | undefined,
): AgentDefaultOverride {
    const override = overrides?.[normalizeAgentKey(flavor)] ?? {};
    const permissionMode = retirePermissionMode(override.permissionMode);
    return permissionMode === override.permissionMode
        ? override
        : { ...override, permissionMode };
}

export type ModelCatalogEntry = {
    code: string;
    value: string;
    description?: string | null;
    efforts?: string[];
};

export type ModelCatalogCarrier = {
    modelCatalog?: {
        claude?: ModelCatalogEntry[];
        codex?: ModelCatalogEntry[];
    } | null;
} | null | undefined;

/**
 * The models the machine's own harness reports for this flavor, in its order
 * with its default first. Empty when the machine runs a CLI that predates the
 * catalog, or for a flavor that does not publish one.
 */
export function getMachineModelCatalog(
    machineMetadata: ModelCatalogCarrier,
    flavor: string | null | undefined,
): ModelCatalogEntry[] {
    const key = normalizeAgentKey(flavor);
    if (key !== 'claude' && key !== 'codex') {
        return [];
    }
    return machineMetadata?.modelCatalog?.[key] ?? [];
}

/**
 * The built-in default model, unless the machine's catalog no longer lists it:
 * then the harness's own default (the catalog's first row) stands in, so a
 * retired id compiled into this client is never what an unpicked chat sends.
 */
function resolveCodeDefaultModel(
    modelMode: string,
    flavor: string | null | undefined,
    machineMetadata: ModelCatalogCarrier,
): string {
    const catalog = getMachineModelCatalog(machineMetadata, flavor);
    if (catalog.length === 0 || modelMode === 'default' || catalog.some((entry) => entry.code === modelMode)) {
        return modelMode;
    }
    return catalog[0].code;
}

export function resolveAgentDefaultConfig(
    overrides: AgentDefaultOverrides | null | undefined,
    flavor: string | null | undefined,
    cliVersion?: string | null,
    machineMetadata?: ModelCatalogCarrier,
): AgentDefaultConfig {
    const codeDefaults = getCodeAgentDefaults(flavor, cliVersion);
    const userOverride = getAgentDefaultOverride(overrides, flavor);
    return {
        permissionMode: userOverride.permissionMode ?? codeDefaults.permissionMode,
        modelMode: userOverride.modelMode
            ?? resolveCodeDefaultModel(codeDefaults.modelMode, flavor, machineMetadata),
        effortLevel: userOverride.effortLevel ?? codeDefaults.effortLevel,
    };
}

export function hasAgentDefaultOverride(
    overrides: AgentDefaultOverrides | null | undefined,
    flavor: string | null | undefined,
    field: AgentDefaultField,
): boolean {
    return getAgentDefaultOverride(overrides, flavor)[field] !== undefined;
}

export function getAgentDefaultOverrideValue(
    overrides: AgentDefaultOverrides | null | undefined,
    flavor: string | null | undefined,
    field: AgentDefaultField,
): string | undefined {
    return getAgentDefaultOverride(overrides, flavor)[field];
}

export function setAgentDefaultOverride(
    overrides: AgentDefaultOverrides | null | undefined,
    flavor: string | null | undefined,
    field: AgentDefaultField,
    value: string | null | undefined,
): AgentDefaultOverrides {
    const key = normalizeAgentKey(flavor);
    const next: AgentDefaultOverrides = { ...(overrides ?? {}) };
    const current: AgentDefaultOverride = { ...(next[key] ?? {}) };

    if (value === null || value === undefined) {
        delete current[field];
    } else {
        current[field] = value;
    }

    if (current.permissionMode === undefined && current.modelMode === undefined && current.effortLevel === undefined) {
        delete next[key];
    } else {
        next[key] = current;
    }

    return next;
}
