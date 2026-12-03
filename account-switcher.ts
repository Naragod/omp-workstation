import { resolveCredentialIdentityKey } from "@oh-my-pi/pi-ai/auth-storage";
import { matchesUsageLimitText, type Model, type UsageReport } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { claudeAccountUsage, type ClaudeAccountUsage, type OpenRouterCredits } from "./account-usage";
import { claudeHeadroom, claudeHeadroomFromHistory, type ClaudeHeadroom } from "./claude-usage";
import { sharedOpenRouterCredits } from "./openrouter-credits";
import {
	accountByName,
	defaultModelFor,
	readAccountConfig,
	removeAccount,
	setDefaultModel,
	setIdentityKey,
	setReplyFixModel,
	uniqueAccountName,
	updateAccount,
	writeAccountConfig,
	type AccountConfig,
	type AccountDefinition,
} from "./accounts";

type OmpModel = Model;

// The limit prompt must appear even when the usage endpoint is rate-limited.
const USAGE_PROBE_MS = 1_500;
// `/account status` can afford a fuller read.
const STATUS_PROBE_MS = 8_000;
// Providers worth offering before OMP has a model list for them.
const COMMON_PROVIDERS = ["openrouter", "anthropic", "litellm"];

const readConfig = readAccountConfig;
const writeConfig = writeAccountConfig;

function anthropicIdentityKeys(ctx: ExtensionContext): string[] {
	const keys: string[] = [];
	for (const { provider, credential } of ctx.modelRegistry.authStorage.credentials.list("anthropic")) {
		if (credential.type !== "oauth") continue;
		const key = resolveCredentialIdentityKey(provider, credential);
		if (key) keys.push(key);
	}
	return keys;
}

function autoBindClaudeAccounts(ctx: ExtensionContext, config: AccountConfig): AccountConfig {
	const keys = anthropicIdentityKeys(ctx);
	const used = new Set(
		config.accounts.map(account => account.identityKey).filter((key): key is string => Boolean(key)),
	);
	let next = config;
	for (const account of config.accounts) {
		if (account.provider !== "anthropic" || account.identityKey) continue;
		const unbound = keys.filter(key => !used.has(key));
		if (unbound.length !== 1) break;
		next = setIdentityKey(next, account.name, unbound[0]);
		used.add(unbound[0]);
	}
	if (next !== config) writeConfig(next);
	return next;
}

// OMP moves a spent Claude session to any other stored login by itself, which
// would mix Work and Personal. Holding each session to the picked login makes a
// spent plan end the turn, and the limit prompt below asks what to do instead.
const sessionHolds = new Map<string, symbol>();

function holdSessionToAccount(ctx: ExtensionContext, account: AccountDefinition, config: AccountConfig): void {
	const identityKey = account.provider === "anthropic" ? account.identityKey : undefined;
	if (!identityKey) {
		releaseSession(ctx);
		return;
	}
	const sessionId = ctx.sessionManager.getSessionId();
	sessionHolds.set(sessionId, ctx.modelRegistry.authStorage.sessions.restrict("anthropic", sessionId, [identityKey]));
}

function releaseSession(ctx: ExtensionContext): void {
	const sessionId = ctx.sessionManager.getSessionId();
	const hold = sessionHolds.get(sessionId);
	if (!hold) return;
	ctx.modelRegistry.authStorage.sessions.unrestrict("anthropic", sessionId, hold);
	sessionHolds.delete(sessionId);
}

function accountModel(account: AccountDefinition, ctx: ExtensionContext, config: AccountConfig): OmpModel | undefined {
	const modelRef = defaultModelFor(config, account);
	if (!modelRef) return ctx.models.list().find(model => model.provider === account.provider);
	const modelId = modelRef.startsWith(`${account.provider}/`) ? modelRef.slice(account.provider.length + 1) : modelRef;
	return ctx.models.resolve(modelRef) ?? ctx.modelRegistry.find(account.provider, modelId);
}

function displayModelName(model: OmpModel | undefined): string {
	if (!model) return "missing model";
	return model.name ?? model.id;
}

// `footer.ts` listens on this channel and redraws the footer line.
const ACCOUNT_CHANGED = "account-switcher:changed";


function stripDateSuffix(id: string): string {
	return id.replace(/-(?:\d{8}|\d{4})$/, "");
}

function splitVersion(id: string): { prefix: string; version: number[]; suffix: string } | undefined {
	const match = /^(.*?)(\d+(?:[.-]\d+)*)(.*)$/.exec(id);
	if (!match) return undefined;
	return {
		prefix: match[1],
		version: match[2].split(/[.-]/).map(part => Number(part)),
		suffix: match[3],
	};
}

function compareVersion(left: number[], right: number[]): number {
	const length = Math.max(left.length, right.length);
	for (let index = 0; index < length; index += 1) {
		const diff = (left[index] ?? 0) - (right[index] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

function currentModelsFor(account: AccountDefinition, ctx: ExtensionContext, showOldModels: boolean): OmpModel[] {
	const providerModels = ctx.models.list().filter(model => model.provider === account.provider);
	if (showOldModels) return providerModels;
	const ids = new Set(providerModels.map(model => model.id));
	const eligible = providerModels.filter(model => {
		if (model.id.includes(":batch")) return false;
		if (model.id.startsWith("~") && model.id.endsWith("-latest")) return false;
		const stripped = stripDateSuffix(model.id);
		return stripped === model.id || !ids.has(stripped);
	});
	const bestByGroup = new Map<string, { model: OmpModel; version: number[] }>();
	const keep = new Set<OmpModel>();
	for (const model of eligible) {
		const parsed = splitVersion(stripDateSuffix(model.id));
		if (!parsed) {
			keep.add(model);
			continue;
		}
		const group = `${parsed.prefix}\0${parsed.suffix}`;
		const current = bestByGroup.get(group);
		if (!current || compareVersion(parsed.version, current.version) > 0) {
			bestByGroup.set(group, { model, version: parsed.version });
		}
	}
	for (const { model } of bestByGroup.values()) keep.add(model);
	return eligible.filter(model => keep.has(model));
}


type AccountSnapshot = {
	reports: readonly UsageReport[];
	loggedIn: Set<string>;
	providerLoggedIn: Set<string>;
	openRouter?: OpenRouterCredits;
	openRouterLoggedIn: boolean;
};

function accountModelId(config: AccountConfig, account: AccountDefinition): string {
	const ref = defaultModelFor(config, account);
	const prefix = `${account.provider}/`;
	return ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
}

// `usage.reports` can wait on a rate-limited usage endpoint. The prompt must
// not: race it, then fall back to OMP's durable history.
async function reportsWithin(ctx: ExtensionContext, timeoutMs: number): Promise<readonly UsageReport[]> {
	const { promise: timeout, resolve: expire } = Promise.withResolvers<null>();
	const timer = setTimeout(() => expire(null), timeoutMs);
	const reports = ctx.modelRegistry.authStorage.usage
		.reports({ provider: "anthropic", signal: AbortSignal.timeout(timeoutMs) })
		.catch(() => null);
	const result = await Promise.race([reports, timeout]);
	clearTimeout(timer);
	return result ?? [];
}

function headroomFor(
	ctx: ExtensionContext,
	reports: readonly UsageReport[],
	identityKey: string,
	modelId: string,
): ClaudeHeadroom | undefined {
	const direct = claudeHeadroom(reports, identityKey, modelId);
	if (direct) return direct;
	const history = ctx.modelRegistry.authStorage.usage.history({ provider: "anthropic" });
	return claudeHeadroomFromHistory(history, identityKey, modelId);
}

async function snapshotAccounts(
	ctx: ExtensionContext,
	timeoutMs: number,
	config: AccountConfig,
): Promise<AccountSnapshot> {
	const loggedIn = new Set(anthropicIdentityKeys(ctx));
	const reportsPromise = reportsWithin(ctx, timeoutMs);
	const openRouterPromise = (async () => {
		const key = await ctx.modelRegistry.getApiKeyForProvider("openrouter").catch(() => undefined);
		if (!key) return { loggedIn: false, credits: undefined };
		const credits = await sharedOpenRouterCredits(key, timeoutMs, { force: true });
		return { loggedIn: true, credits };
	})();
	const providers = [...new Set(config.accounts.map(account => account.provider))];
	const providerLoginsPromise = Promise.all(
		providers.map(async provider => {
			const key = await ctx.modelRegistry.getApiKeyForProvider(provider).catch(() => undefined);
			return [provider, Boolean(key)] as const;
		}),
	);
	const [reports, openRouter, providerLogins] = await Promise.all([
		reportsPromise,
		openRouterPromise,
		providerLoginsPromise,
	]);
	return {
		reports,
		loggedIn,
		providerLoggedIn: new Set(providerLogins.filter(([, ready]) => ready).map(([provider]) => provider)),
		openRouter: openRouter.credits,
		openRouterLoggedIn: openRouter.loggedIn,
	};
}

function claudeUsageFor(
	config: AccountConfig,
	account: AccountDefinition,
	snapshot: AccountSnapshot,
): ClaudeAccountUsage | undefined {
	if (!account.identityKey) return undefined;
	return claudeAccountUsage(snapshot.reports, account.identityKey, accountModelId(config, account));
}

function accountUsageText(config: AccountConfig, account: AccountDefinition, snapshot: AccountSnapshot): string {
	if (account.provider === "openrouter") {
		if (!snapshot.openRouterLoggedIn) return "not logged in";
		if (!snapshot.openRouter) return "credits unavailable";
		return `$${snapshot.openRouter.left.toFixed(2)} left`;
	}
	if (account.provider !== "anthropic") {
		return snapshot.providerLoggedIn.has(account.provider)
			? "logged in"
			: `not logged in (run /login ${account.provider})`;
	}
	if (!account.identityKey) return "not bound";
	if (!snapshot.loggedIn.has(account.identityKey)) return "login missing";
	const usage = claudeUsageFor(config, account, snapshot);
	if (!usage) return "usage unavailable";
	const parts: string[] = [];
	if (usage.email) parts.push(usage.email);
	if (usage.plan) parts.push(usage.plan);
	if (usage.headroom) {
		parts.push(`${Math.round(usage.headroom.percentLeft)}% left`);
		if (usage.headroom.resetsAt) parts.push(`resets ${formatReset(usage.headroom.resetsAt)}`);
	}
	if (usage.resetCreditsAvailable > 0) {
		parts.push(`${usage.resetCreditsAvailable} reset${usage.resetCreditsAvailable === 1 ? "" : "s"}`);
	}
	return parts.join(" · ") || "usage unavailable";
}

function accountDescription(config: AccountConfig, account: AccountDefinition, snapshot: AccountSnapshot): string {
	const active = config.activeAccount === account.name ? "active · " : "";
	return `${active}${accountUsageText(config, account, snapshot)} · ${defaultModelFor(config, account) || "first model"}`;
}

async function accountStatusLines(ctx: ExtensionContext, config: AccountConfig): Promise<string[]> {
	const snapshot = await snapshotAccounts(ctx, STATUS_PROBE_MS, config);
	const lines = [
		`Active account: ${config.activeAccount || "none"}`,
		`External fix spend: ${config.allowExternalFixSpend ? "on" : "off"}`,
	];
	for (const account of config.accounts) {
		const active = config.activeAccount === account.name ? " (active)" : "";
		lines.push("", `${account.label}${active}`);
		if (account.provider === "openrouter") {
			if (!snapshot.openRouterLoggedIn) {
				lines.push("  Login: missing (run /login openrouter)");
			} else if (!snapshot.openRouter) {
				lines.push("  Credits: unavailable");
			} else {
				lines.push(
					`  Credits: $${snapshot.openRouter.left.toFixed(2)} left (${Math.round(snapshot.openRouter.percentLeft)}%)`,
				);
			}
		} else if (account.provider === "anthropic") {
			const usage = claudeUsageFor(config, account, snapshot);
			if (!account.identityKey) {
				lines.push("  Login: not bound (run /account bind <identity key>)");
			} else if (!snapshot.loggedIn.has(account.identityKey)) {
				lines.push(`  Login: missing for ${account.identityKey} (run /login anthropic)`);
			} else if (!usage) {
				lines.push("  Usage: unavailable");
			} else {
				if (usage.email) lines.push(`  Login: ${usage.email}`);
				if (usage.plan) lines.push(`  Plan: ${usage.plan}`);
				for (const window of usage.windows) {
					const reset = window.resetsAt ? `, resets ${formatReset(window.resetsAt)}` : "";
					lines.push(`  ${window.label}: ${Math.round(window.percentLeft)}% left${reset}`);
				}
				if (usage.resetCreditsAvailable > 0) {
					lines.push(
						`  Banked resets: ${usage.resetCreditsAvailable} (${usage.resetCreditsRedeemable} redeemable now)`,
					);
				}
			}
		} else {
			lines.push(`  Provider: ${account.provider}`);
			lines.push(
				snapshot.providerLoggedIn.has(account.provider)
					? "  Login: ready"
					: `  Login: missing (run /login ${account.provider})`,
			);
		}
		lines.push(`  Default: ${defaultModelFor(config, account) || "(first available)"}`);
		lines.push(`  Lint fix: ${config.replyFixModels[account.name] || account.defaultModel || "off"}`);
	}
	return lines;
}

async function switchAccount(pi: ExtensionAPI, ctx: ExtensionContext, account: AccountDefinition): Promise<boolean> {
	const config = autoBindClaudeAccounts(ctx, { ...readConfig(), activeAccount: account.name });
	writeConfig(config);
	holdSessionToAccount(ctx, account, config);
	pi.events.emit(ACCOUNT_CHANGED, account.name);
	const model = accountModel(account, ctx, config);
	const modelRef = defaultModelFor(config, account) || `${account.provider}'s first model`;
	if (!model) {
		ctx.ui.notify(`${account.label} selected, but ${modelRef} is not in OMP's model list. Run /login ${account.provider}.`, "warning");
		return false;
	}
	const switched = await pi.setModel(model);
	if (!switched) {
		ctx.ui.notify(`${account.label} selected, but ${account.provider} has no usable login. Run /login ${account.provider}.`, "warning");
		return false;
	}
	ctx.ui.notify(`Account: ${account.label} · ${displayModelName(model)}`, "info");
	return true;
}

function providerChoices(ctx: ExtensionContext, config: AccountConfig): string[] {
	const providers = new Set(COMMON_PROVIDERS);
	for (const model of ctx.models.list()) providers.add(model.provider);
	for (const { provider } of ctx.modelRegistry.authStorage.credentials.list()) providers.add(provider);
	for (const provider of ctx.modelRegistry.getDiscoverableProviders()) providers.add(provider);
	for (const account of config.accounts) providers.add(account.provider);
	return [...providers].sort();
}

async function pickProvider(ctx: ExtensionContext, config: AccountConfig): Promise<string | undefined> {
	const other = "Other provider...";
	const options = providerChoices(ctx, config).map(provider => ({
		label: provider,
		description: ctx.modelRegistry.authStorage.credentials.has(provider) ? "login saved" : "no login saved",
	}));
	options.push({ label: other, description: "Type a provider id from models.yml" });
	const choice = await ctx.ui.select("Provider", options);
	if (!choice) return undefined;
	if (choice !== other) return choice;
	const typed = (await ctx.ui.input("Provider id", "litellm"))?.trim().toLowerCase();
	if (!typed) return undefined;
	if (!/^[a-z0-9][a-z0-9-]*$/.test(typed)) {
		ctx.ui.notify("A provider id uses lowercase letters, numbers, and dashes.", "warning");
		return undefined;
	}
	return typed;
}

async function pickModel(
	ctx: ExtensionContext,
	account: AccountDefinition,
	title: string,
): Promise<string | undefined> {
	const typed = "Type a model id";
	const first = "Use first available model";
	const options = ctx.models
		.list()
		.filter(model => model.provider === account.provider)
		.map(model => ({ label: `${model.provider}/${model.id}`, description: model.name ?? model.provider }));
	options.push({ label: typed, description: "Enter a provider-qualified ref" }, { label: first, description: "Pick at switch time" });
	const choice = await ctx.ui.select(title, options);
	if (!choice) return undefined;
	if (choice === first) return "";
	if (choice !== typed) return choice;
	const entered = await ctx.ui.input("Model ref", `${account.provider}/model-id`);
	return entered?.trim() || undefined;
}

async function pickFixModel(
	ctx: ExtensionContext,
	account: AccountDefinition,
): Promise<string | undefined> {
	const typed = "Type a model ref";
	const options = [
		{ label: "off", description: "Skip the rewrite on this account" },
		...ctx.models
			.list()
			.filter(model => model.provider === account.provider)
			.map(model => ({ label: `${model.provider}/${model.id}`, description: model.name ?? model.provider })),
		{ label: typed, description: "Enter a provider-qualified ref" },
	];
	const choice = await ctx.ui.select(`${account.label} lint fix model`, options);
	if (!choice) return undefined;
	if (choice !== typed) return choice;
	const entered = await ctx.ui.input("Model ref", `${account.provider}/model-id`);
	return entered?.trim() || undefined;
}

async function pickAccount(
	ctx: ExtensionContext,
	config: AccountConfig,
	title: string,
): Promise<AccountDefinition | undefined> {
	if (config.accounts.length === 0) {
		ctx.ui.notify("No accounts yet. Run /account add.", "warning");
		return undefined;
	}
	const choice = await ctx.ui.select(
		title,
		config.accounts.map(account => ({
			label: account.label,
			description: `${account.provider} · ${defaultModelFor(config, account) || "first model"}`,
		})),
	);
	return accountByName(config, choice);
}

async function addAccount(ctx: ExtensionContext, args: string[]): Promise<void> {
	const config = readConfig();
	const direct = args.length > 0;
	const provider = direct ? args[0].toLowerCase() : await pickProvider(ctx, config);
	if (!provider) return;
	if (!/^[a-z0-9][a-z0-9-]*$/.test(provider)) {
		ctx.ui.notify("A provider id uses lowercase letters, numbers, and dashes.", "warning");
		return;
	}
	const fallbackLabel = provider === "litellm" ? "LiteLLM" : provider;
	const label = direct
		? args[1]?.trim() || fallbackLabel
		: (await ctx.ui.input("Account name", fallbackLabel))?.trim();
	if (!label) return;
	const account: AccountDefinition = {
		name: uniqueAccountName(label, config.accounts),
		label,
		provider,
		defaultModel: direct ? args[2] ?? "" : "",
	};
	if (!direct) {
		const model = await pickModel(ctx, account, `${label} default model`);
		if (model === undefined) return;
		account.defaultModel = model;
	}
	writeConfig({
		...config,
		accounts: [...config.accounts, account],
		activeAccount: config.activeAccount || account.name,
	});
	const key = await ctx.modelRegistry.getApiKeyForProvider(provider).catch(() => undefined);
	ctx.ui.notify(
		key ? `Added ${label}.` : `Added ${label}. Run /login ${provider} to sign in.`,
		"info",
	);
}

async function editAccount(ctx: ExtensionContext, accountName: string | undefined): Promise<void> {
	let config = readConfig();
	const picked = accountName ? accountByName(config, accountName) : await pickAccount(ctx, config, "Edit account");
	if (!picked) {
		if (accountName) ctx.ui.notify(`No account named ${accountName}.`, "warning");
		return;
	}
	while (true) {
		const current = accountByName(config, picked.name);
		if (!current) return;
		const options = [
			{ label: "Rename", description: current.label },
			{ label: "Provider", description: current.provider },
			{ label: "Default model", description: defaultModelFor(config, current) || "(first available)" },
			{
				label: "Lint fix model",
				description: config.replyFixModels[current.name] ?? current.defaultModel ?? "off",
			},
		];
		if (current.provider === "anthropic") {
			options.push({ label: "Identity key", description: current.identityKey ?? "not bound" });
		}
		options.push({ label: "Done", description: "Save and close" });
		const choice = await ctx.ui.select(`Edit ${current.label}`, options);
		if (!choice || choice === "Done") return;
		if (choice === "Rename") {
			const label = (await ctx.ui.input("Account name", current.label))?.trim();
			if (label) config = updateAccount(config, current.name, { label });
		} else if (choice === "Provider") {
			const provider = await pickProvider(ctx, config);
			if (provider) {
				config = updateAccount(config, current.name, {
					provider,
					identityKey: provider === "anthropic" ? current.identityKey : undefined,
				});
			}
		} else if (choice === "Default model") {
			const model = await pickModel(ctx, current, `${current.label} default model`);
			if (model !== undefined) config = setDefaultModel(config, current, model);
		} else if (choice === "Lint fix model") {
			const model = await pickFixModel(ctx, current);
			if (model !== undefined) config = setReplyFixModel(config, current, model);
		} else if (choice === "Identity key") {
			const key = (await ctx.ui.input("Identity key", current.identityKey ?? "email:...|org:..."))?.trim();
			if (key) config = setIdentityKey(config, current.name, key);
		}
		writeConfig(config);
	}
}

async function deleteAccount(ctx: ExtensionContext, accountName: string | undefined): Promise<void> {
	const config = readConfig();
	const account = accountName ? accountByName(config, accountName) : await pickAccount(ctx, config, "Delete account");
	if (!account) {
		if (accountName) ctx.ui.notify(`No account named ${accountName}.`, "warning");
		return;
	}
	const approved = await ctx.ui.confirm(
		`Delete ${account.label}?`,
		`Remove ${account.label} (${account.provider}) from /account. Its login stays in OMP.`,
	);
	if (!approved) return;
	writeConfig(removeAccount(config, account.name));
	ctx.ui.notify(`Deleted ${account.label}.`, "info");
}

async function handleAccount(pi: ExtensionAPI, ctx: ExtensionContext, args: string): Promise<void> {
	const parts = args.trim().split(/\s+/).filter(Boolean);
	const command = parts[0]?.toLowerCase();
	const config = readConfig();
	if (command === "status") {
		ctx.ui.notify((await accountStatusLines(ctx, config)).join("\n"), "info");
		return;
	}
	if (command === "add") {
		await addAccount(ctx, parts.slice(1));
		return;
	}
	if (command === "edit") {
		await editAccount(ctx, parts[1]);
		return;
	}
	if (command === "delete" || command === "remove" || command === "rm") {
		await deleteAccount(ctx, parts[1]);
		return;
	}
	if (command === "external-fix-spend" || command === "external-spend") {
		if (parts[1] !== "on" && parts[1] !== "off") {
			ctx.ui.notify("Use /account external-fix-spend on or off.", "warning");
			return;
		}
		writeConfig({ ...config, allowExternalFixSpend: parts[1] === "on" });
		ctx.ui.notify(`External fix spend ${parts[1]}.`, "info");
		return;
	}
	if (command === "model" || command === "default-model") {
		const account = accountByName(config, parts[1]);
		const model = parts.slice(2).join(" ");
		if (!account || !model) {
			ctx.ui.notify("Use /account model <account> <provider/model>.", "warning");
			return;
		}
		writeConfig(setDefaultModel(config, account, model));
		ctx.ui.notify(`${account.label} default model set.`, "info");
		return;
	}
	if (command === "fix-model" || command === "lint-model") {
		const account = accountByName(config, parts[1]);
		const model = parts.slice(2).join(" ");
		if (!account || !model) {
			ctx.ui.notify("Use /account fix-model <account> <provider/model|off>.", "warning");
			return;
		}
		writeConfig(setReplyFixModel(config, account, model));
		ctx.ui.notify(`${account.label} lint fix model set.`, "info");
		return;
	}
	if (command === "bind") {
		const account = accountByName(config, parts[1]);
		const identityKey = parts.slice(2).join(" ");
		if (!account || account.provider !== "anthropic" || !identityKey) {
			ctx.ui.notify("Use /account bind <anthropic account> <identity key>.", "warning");
			return;
		}
		writeConfig(setIdentityKey(config, account.name, identityKey));
		ctx.ui.notify(`${account.label} bound.`, "info");
		return;
	}
	const named = accountByName(config, command);
	if (named) {
		await switchAccount(pi, ctx, named);
		return;
	}
	const snapshot = await snapshotAccounts(ctx, USAGE_PROBE_MS, config);
	const options = config.accounts.map(account => ({
		label: account.label,
		description: accountDescription(config, account, snapshot),
	}));
	options.push(
		{ label: "+ Add account", description: "Connect LiteLLM or another provider" },
		{ label: "~ Edit account", description: "Rename, provider, or models" },
		{ label: "- Delete account", description: "Remove an account" },
	);
	const choice = await ctx.ui.select("Account", options);
	if (choice === "+ Add account") return addAccount(ctx, []);
	if (choice === "~ Edit account") return editAccount(ctx, undefined);
	if (choice === "- Delete account") return deleteAccount(ctx, undefined);
	const picked = accountByName(config, choice);
	if (picked) await switchAccount(pi, ctx, picked);
}

async function handleModel(pi: ExtensionAPI, ctx: ExtensionContext, query: string | undefined): Promise<void> {
	const config = autoBindClaudeAccounts(ctx, readConfig());
	const account = accountByName(config, config.activeAccount) ?? config.accounts[0];
	if (!account) {
		ctx.ui.notify("No accounts yet. Run /account add.", "warning");
		return;
	}
	holdSessionToAccount(ctx, account, config);
	const models = currentModelsFor(account, ctx, config.showOldModels);
	if (models.length === 0) {
		ctx.ui.notify(`No ${account.label} models found. Run /login ${account.provider}.`, "warning");
		return;
	}
	const needle = query?.toLowerCase().trim();
	const matches = needle
		? models.filter(model => model.id.toLowerCase().includes(needle) || (model.name ?? "").toLowerCase().includes(needle))
		: models;
	if (matches.length === 0) {
		ctx.ui.notify(`No ${account.label} model matches ${query}.`, "warning");
		return;
	}
	const defaultModel = defaultModelFor(config, account);
	let picked = matches.length === 1
		? matches[0]
		: matches.find(model => model.id === query || `${model.provider}/${model.id}` === query)
			?? matches.find(model => `${model.provider}/${model.id}` === defaultModel)
			?? matches.find(model => model.id === defaultModel.slice(account.provider.length + 1));
	if (!picked) {
		const choice = await ctx.ui.select(`${account.label} models`, matches.map(model => ({ label: model.id, description: model.name ?? model.provider })));
		picked = matches.find(model => model.id === choice);
		if (!picked) return;
	}
	const switched = await pi.setModel(picked);
	if (!switched) {
		ctx.ui.notify(`Could not switch to ${picked.provider}/${picked.id}.`, "warning");
		return;
	}
	ctx.ui.notify(`Model: ${account.label} · ${displayModelName(picked)}`, "info");
}

const CONTINUE_TEXT = "The last request stopped at the Claude plan's usage limit. Continue the task where you left off.";
// The wait checks the clock this often, so a Mac that slept past the reset catches up on wake.
const WAIT_TICK_MS = 30_000;
// A window reopens right at its reset; a minute of margin avoids one more refusal.
const RESET_MARGIN_MS = 60_000;

type LimitAnswer = { continue: true; additionalContext: string } | undefined;

function formatReset(at: number): string {
	const date = new Date(at);
	const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	if (date.toDateString() === new Date().toDateString()) return time;
	return `${date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}, ${time}`;
}

function retryAfterMs(errorText: string): number | undefined {
	const match = /retry-after-ms\s*[:=]\s*(\d+)/i.exec(errorText);
	if (!match) return undefined;
	const ms = Number(match[1]);
	return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

// Asked when the active Claude login runs out mid-task: wait for the reset, move
// to the other Claude login, or pay for OpenRouter. Every pick but Stop resumes.
// Runs detached from `session_stop`, whose 30s handler cap would otherwise kill
// the picker before the user can answer.
async function askAtLimit(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	account: AccountDefinition,
	waitUntil: (at: number) => void,
	retryMs: number | undefined,
	signal: AbortSignal,
): Promise<LimitAnswer> {
	const config = readConfig();
	const modelId = ctx.model?.id ?? "";
	const reports = await reportsWithin(ctx, USAGE_PROBE_MS);
	if (signal.aborted) return undefined;
	const headroom = (candidate: AccountDefinition) => {
		const identityKey = candidate.identityKey;
		return identityKey ? headroomFor(ctx, reports, identityKey, modelId) : undefined;
	};
	const resetsAt = headroom(account)?.resetsAt ?? (retryMs ? Date.now() + retryMs : undefined);
	const other = config.accounts.find(
		candidate => candidate.provider === "anthropic" && candidate.name !== account.name && candidate.identityKey,
	);
	const otherLeft = other ? headroom(other) : undefined;
	const openRouter = config.accounts.find(candidate => candidate.provider === "openrouter");
	const continueOn = async (next: AccountDefinition): Promise<LimitAnswer> => {
		if (!(await switchAccount(pi, ctx, next))) return undefined;
		return { continue: true, additionalContext: CONTINUE_TEXT };
	};

	const options: { label: string; pick: () => Promise<LimitAnswer> }[] = [];
	if (resetsAt) {
		options.push({
			label: `Wait until ${formatReset(resetsAt)}, then continue`,
			pick: async () => {
				waitUntil(resetsAt);
				return undefined;
			},
		});
	}
	const isOtherSpent = otherLeft !== undefined && otherLeft.percentLeft <= 0;
	if (other && !isOtherSpent) {
		const left = otherLeft ? ` (${Math.round(otherLeft.percentLeft)}% left)` : "";
		options.push({ label: `Switch to ${other.label}${left} and continue`, pick: () => continueOn(other) });
	}
	if (openRouter) {
		const model = defaultModelFor(config, openRouter);
		options.push({ label: `Use OpenRouter (${model}, spends credits) and continue`, pick: () => continueOn(openRouter) });
	}
	options.push({ label: "Stop here", pick: async () => undefined });

	const otherNote = other && isOtherSpent ? `. ${other.label} is out too` : "";
	const choice = await ctx.ui.select(
		`${account.label} reached its Claude plan limit${otherNote}`,
		options.map(o => o.label),
		{ signal },
	);
	if (signal.aborted) return undefined;
	return options.find(o => o.label === choice)?.pick();
}

export default function accountSwitcher(pi: ExtensionAPI) {
	let waitTimer: ReturnType<typeof setInterval> | undefined;
	let limitPrompt: AbortController | undefined;
	const stopWaiting = () => {
		clearInterval(waitTimer);
		waitTimer = undefined;
	};
	const closeLimitPrompt = () => {
		limitPrompt?.abort();
		limitPrompt = undefined;
	};
	const waitUntil = (ctx: ExtensionContext, resetsAt: number) => {
		stopWaiting();
		ctx.ui.notify(`Waiting for the plan to reset at ${formatReset(resetsAt)}, then the task goes on. Send any message to cancel.`, "info");
		waitTimer = setInterval(() => {
			if (Date.now() < resetsAt + RESET_MARGIN_MS) return;
			stopWaiting();
			void pi.sendUserMessage(CONTINUE_TEXT);
		}, WAIT_TICK_MS);
	};
	const runLimitPrompt = async (ctx: ExtensionContext, account: AccountDefinition, retryMs: number | undefined) => {
		if (limitPrompt) return;
		const abort = new AbortController();
		limitPrompt = abort;
		try {
			const answer = await askAtLimit(pi, ctx, account, at => waitUntil(ctx, at), retryMs, abort.signal);
			if (answer?.continue) await pi.sendUserMessage(answer.additionalContext);
		} catch {
			// The session or its UI went away.
		} finally {
			if (limitPrompt === abort) limitPrompt = undefined;
		}
	};

	pi.on("session_start", (_event, ctx) => {
		const config = autoBindClaudeAccounts(ctx, readConfig());
		const account = accountByName(config, config.activeAccount) ?? config.accounts[0];
		if (!account) {
			releaseSession(ctx);
			return;
		}
		holdSessionToAccount(ctx, account, config);
	});

	pi.on("session_stop", (event, ctx) => {
		const message = event.last_assistant_message;
		if (!ctx.hasUI || message?.role !== "assistant" || message.stopReason !== "error") return undefined;
		const errorText = message.errorMessage ?? "";
		if (!matchesUsageLimitText(errorText) && !/\b429\b|rate.?limit/i.test(errorText)) return undefined;
		const config = readConfig();
		const account = accountByName(config, config.activeAccount);
		if (account?.provider !== "anthropic") return undefined;
		void runLimitPrompt(ctx, account, retryAfterMs(errorText));
		return undefined;
	});

	pi.on("session_shutdown", (_event, ctx) => {
		stopWaiting();
		closeLimitPrompt();
		releaseSession(ctx);
	});

	pi.on("input", async (event, ctx) => {
		// A message typed while waiting for a reset takes over from the wait and
		// closes a limit prompt that is still open.
		stopWaiting();
		closeLimitPrompt();
		const text = event.text.trim();
		if (text === "/model" || text.startsWith("/model ")) {
			await handleModel(pi, ctx, text.startsWith("/model ") ? text.slice(7).trim() : undefined);
			return { handled: true };
		}
		return undefined;
	});


	pi.registerCommand("account", {
		description: "Add, edit, delete, or switch accounts: /account [add|edit|delete|status]",
		getArgumentCompletions: prefix => {
			const config = readConfig();
			const [first = "", ...rest] = prefix.trimStart().split(/\s+/);
			const accounts = config.accounts.map(account => ({ value: account.name, label: account.label }));
			if (first === "add" && rest.length <= 1) {
				const typed = (rest[0] ?? "").toLowerCase();
				return COMMON_PROVIDERS.filter(provider => provider.startsWith(typed)).map(provider => ({
					value: `add ${provider}`,
					label: provider,
				}));
			}
			if (rest.length === 1) {
				if (["edit", "delete", "remove", "rm", "model", "default-model", "fix-model", "lint-model", "bind"].includes(first)) {
					return accounts.map(account => ({ value: `${first} ${account.value}`, label: account.label }));
				}
				if (first === "external-fix-spend" || first === "external-spend") {
					return [
						{ value: `${first} on`, label: "On" },
						{ value: `${first} off`, label: "Off" },
					];
				}
				return [];
			}
			if (rest.length > 1) return [];
			const commands = [
				{ value: "status", label: "Status" },
				{ value: "add", label: "Add account" },
				{ value: "edit", label: "Edit account" },
				{ value: "delete", label: "Delete account" },
				{ value: "model", label: "Set default model" },
				{ value: "fix-model", label: "Set lint fix model" },
				{ value: "bind", label: "Bind Anthropic identity" },
				{ value: "external-fix-spend", label: "External fix spend" },
			];
			return [...commands, ...accounts].filter(option => option.value.startsWith(first.toLowerCase()));
		},
		handler: async (args, ctx) => {
			await handleAccount(pi, ctx, args);
		},
	});

	pi.registerCommand("model", {
		description: "Switch models for the active account",
		handler: async (args, ctx) => {
			await handleModel(pi, ctx, args.trim() || undefined);
		},
	});

}
