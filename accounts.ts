import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type AccountDefinition = {
	/** Command name, unique and lowercase, as in `/account litellm`. */
	name: string;
	/** Display name. */
	label: string;
	/** OMP provider id, as in `/login litellm`. */
	provider: string;
	/** Provider-qualified model ref. Empty picks the provider's first model. */
	defaultModel: string;
	/** Anthropic OAuth identity, `email:<email>|org:<org>`. */
	identityKey?: string;
};

export type AccountConfig = {
	activeAccount: string;
	showOldModels: boolean;
	allowExternalFixSpend: boolean;
	accounts: AccountDefinition[];
	defaultModels: Record<string, string>;
	replyFixModels: Record<string, string>;
};

export const ACCOUNT_CONFIG_PATH = join(homedir(), ".omp", "agent", "account-switcher.json");

export const DEFAULT_ACCOUNTS: readonly AccountDefinition[] = [
	{ name: "openrouter", label: "OpenRouter", provider: "openrouter", defaultModel: "openrouter/amazon/ergo-1.0" },
	{ name: "personal", label: "Personal", provider: "anthropic", defaultModel: "anthropic/claude-opus-5-5" },
	{ name: "work", label: "Work", provider: "anthropic", defaultModel: "anthropic/claude-opus-5-5" },
];

export const DEFAULT_REPLY_FIX_MODELS: Record<string, string> = {
	openrouter: "openrouter/qwen/qwen3.7-flash",
	personal: "anthropic/claude-haiku-5-5",
	work: "anthropic/claude-haiku-5-5",
};

function readJson(path: string): Record<string, unknown> {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	} catch {
		return {};
	}
}

function stringField(value: unknown, key: string): string | undefined {
	if (typeof value !== "object" || value === null || !(key in value)) return undefined;
	const field = (value as Record<string, unknown>)[key];
	return typeof field === "string" ? field : undefined;
}

function readStringMap(value: unknown): Record<string, string> {
	const entries: Record<string, string> = {};
	if (typeof value !== "object" || value === null) return entries;
	for (const [key, field] of Object.entries(value)) {
		if (typeof field === "string") entries[key] = field;
	}
	return entries;
}

function readAccount(value: unknown): AccountDefinition | undefined {
	const name = stringField(value, "name")?.trim();
	const label = stringField(value, "label")?.trim();
	const provider = stringField(value, "provider")?.trim();
	const defaultModel = stringField(value, "defaultModel")?.trim() ?? "";
	if (!name || !label || !provider) return undefined;
	const identityKey = stringField(value, "identityKey")?.trim();
	return { name, label, provider, defaultModel, identityKey: identityKey || undefined };
}

export function slugifyAccountName(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
}

export function uniqueAccountName(base: string, accounts: readonly AccountDefinition[]): string {
	const slug = slugifyAccountName(base) || "account";
	const names = new Set(accounts.map(account => account.name));
	if (!names.has(slug)) return slug;
	for (let suffix = 2; ; suffix += 1) {
		const candidate = `${slug}-${suffix}`;
		if (!names.has(candidate)) return candidate;
	}
}

function defaultConfig(): AccountConfig {
	return {
		activeAccount: "openrouter",
		showOldModels: false,
		allowExternalFixSpend: false,
		accounts: DEFAULT_ACCOUNTS.map(account => ({ ...account })),
		defaultModels: {},
		replyFixModels: { ...DEFAULT_REPLY_FIX_MODELS },
	};
}

export function readAccountConfig(): AccountConfig {
	if (!existsSync(ACCOUNT_CONFIG_PATH)) return defaultConfig();
	const raw = readJson(ACCOUNT_CONFIG_PATH);
	const legacyIdentity: Record<string, string | undefined> = {
		personal: stringField(raw, "personalIdentityKey"),
		work: stringField(raw, "workIdentityKey"),
	};
	let accounts: AccountDefinition[];
	if (Array.isArray(raw.accounts)) {
		const seen = new Set<string>();
		accounts = [];
		for (const entry of raw.accounts) {
			const account = readAccount(entry);
			if (!account || seen.has(account.name)) continue;
			seen.add(account.name);
			accounts.push(account);
		}
	} else {
		accounts = DEFAULT_ACCOUNTS.map(account => ({
			...account,
			identityKey: legacyIdentity[account.name],
		}));
	}
	const activeAccount = accounts.some(account => account.name === raw.activeAccount)
		? String(raw.activeAccount)
		: accounts[0]?.name ?? "";
	return {
		activeAccount,
		showOldModels: raw.showOldModels === true,
		allowExternalFixSpend: raw.allowExternalFixSpend === true,
		accounts,
		defaultModels: readStringMap(raw.defaultModels),
		replyFixModels: { ...DEFAULT_REPLY_FIX_MODELS, ...readStringMap(raw.replyFixModels) },
	};
}

export function writeAccountConfig(config: AccountConfig): void {
	const personal = config.accounts.find(account => account.name === "personal");
	const work = config.accounts.find(account => account.name === "work");
	const payload = {
		activeAccount: config.activeAccount,
		showOldModels: config.showOldModels,
		allowExternalFixSpend: config.allowExternalFixSpend,
		accounts: config.accounts,
		defaultModels: config.defaultModels,
		replyFixModels: config.replyFixModels,
		// Older copies of the footer read these two fields.
		personalIdentityKey: personal?.identityKey,
		workIdentityKey: work?.identityKey,
	};
	writeFileSync(ACCOUNT_CONFIG_PATH, `${JSON.stringify(payload, null, 2)}\n`);
}

export function accountByName(config: AccountConfig, name: string | undefined): AccountDefinition | undefined {
	if (!name) return undefined;
	const normalized = name.toLowerCase();
	return config.accounts.find(
		account => account.name.toLowerCase() === normalized || account.label.toLowerCase() === normalized,
	);
}

export function defaultModelFor(config: AccountConfig, account: AccountDefinition): string {
	return config.defaultModels[account.name] ?? account.defaultModel;
}

export function setDefaultModel(config: AccountConfig, account: AccountDefinition, model: string): AccountConfig {
	return { ...config, defaultModels: { ...config.defaultModels, [account.name]: model } };
}

export function setReplyFixModel(config: AccountConfig, account: AccountDefinition, model: string): AccountConfig {
	return { ...config, replyFixModels: { ...config.replyFixModels, [account.name]: model } };
}

export function setIdentityKey(config: AccountConfig, accountName: string, identityKey: string): AccountConfig {
	return {
		...config,
		accounts: config.accounts.map(account =>
			account.name === accountName ? { ...account, identityKey } : account,
		),
	};
}

export function updateAccount(
	config: AccountConfig,
	accountName: string,
	patch: Partial<Omit<AccountDefinition, "name">>,
): AccountConfig {
	return {
		...config,
		accounts: config.accounts.map(account =>
			account.name === accountName ? { ...account, ...patch } : account,
		),
	};
}

export function removeAccount(config: AccountConfig, accountName: string): AccountConfig {
	const accounts = config.accounts.filter(account => account.name !== accountName);
	const defaultModels = { ...config.defaultModels };
	const replyFixModels = { ...config.replyFixModels };
	delete defaultModels[accountName];
	delete replyFixModels[accountName];
	return {
		...config,
		accounts,
		defaultModels,
		replyFixModels,
		activeAccount: config.activeAccount === accountName ? accounts[0]?.name ?? "" : config.activeAccount,
	};
}

/**
 * The model the reply gate rewrites with. A custom account uses its own default
 * model, so the gate runs on every provider without spending elsewhere.
 */
export function replyFixModelFor(config: AccountConfig, account: AccountDefinition): string | undefined {
	return config.replyFixModels[account.name] ?? DEFAULT_REPLY_FIX_MODELS[account.name] ?? account.defaultModel;
}