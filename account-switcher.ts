import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveCredentialIdentityKey } from "@oh-my-pi/pi-ai/auth-storage";
import { matchesUsageLimitText, type Model, type UsageReport } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import {
	claudeAccountUsage,
	type ClaudeAccountUsage,
	type OpenRouterCredits,
} from "./account-usage";
import { claudeHeadroom, claudeHeadroomFromHistory, type ClaudeHeadroom } from "./claude-usage";
import { sharedOpenRouterCredits } from "./openrouter-credits";

type AccountName = "openrouter" | "personal" | "work";
type OmpModel = Model;

type AccountDefinition = {
	name: AccountName;
	label: string;
	provider: string;
	defaultModel: string;
};

type AccountConfig = {
	activeAccount: AccountName;
	showOldModels: boolean;
	allowExternalFixSpend: boolean;
	defaultModels: Partial<Record<AccountName, string>>;
	replyFixModels: Partial<Record<AccountName, string>>;
	personalIdentityKey?: string;
	workIdentityKey?: string;
};

const CONFIG_PATH = join(homedir(), ".omp", "agent", "account-switcher.json");
// The limit prompt must appear even when the usage endpoint is rate-limited.
const USAGE_PROBE_MS = 1_500;
// `/account status` can afford a fuller read.
const STATUS_PROBE_MS = 8_000;

const ACCOUNTS: readonly AccountDefinition[] = [
	{ name: "openrouter", label: "OpenRouter", provider: "openrouter", defaultModel: "openrouter/amazon/ergo-1.0" },
	{ name: "personal", label: "Personal", provider: "anthropic", defaultModel: "anthropic/claude-opus-5-5" },
	{ name: "work", label: "Work", provider: "anthropic", defaultModel: "anthropic/claude-opus-5-5" },
];

const DEFAULT_CONFIG: AccountConfig = {
	activeAccount: "openrouter",
	showOldModels: false,
	allowExternalFixSpend: false,
	defaultModels: {},
	replyFixModels: {
		openrouter: "openrouter/qwen/qwen3.7-flash",
		personal: "anthropic/claude-haiku-5-5",
		work: "anthropic/claude-haiku-5-5",
	},
};

function readStringModelMap(value: unknown): Partial<Record<AccountName, string>> {
	const models: Partial<Record<AccountName, string>> = {};
	if (typeof value !== "object" || value === null) return models;
	if ("openrouter" in value && typeof value.openrouter === "string") models.openrouter = value.openrouter;
	if ("personal" in value && typeof value.personal === "string") models.personal = value.personal;
	if ("work" in value && typeof value.work === "string") models.work = value.work;
	return models;
}

function readConfig(): AccountConfig {
	if (!existsSync(CONFIG_PATH)) return { ...DEFAULT_CONFIG, replyFixModels: { ...DEFAULT_CONFIG.replyFixModels } };
	const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Partial<AccountConfig>;
	const activeAccount = ACCOUNTS.some(account => account.name === raw.activeAccount) ? raw.activeAccount : DEFAULT_CONFIG.activeAccount;
	return {
		activeAccount,
		showOldModels: raw.showOldModels === true,
		allowExternalFixSpend: raw.allowExternalFixSpend === true,
		defaultModels: readStringModelMap(raw.defaultModels),
		replyFixModels: { ...DEFAULT_CONFIG.replyFixModels, ...readStringModelMap(raw.replyFixModels) },
		personalIdentityKey: typeof raw.personalIdentityKey === "string" ? raw.personalIdentityKey : undefined,
		workIdentityKey: typeof raw.workIdentityKey === "string" ? raw.workIdentityKey : undefined,
	};
}

function writeConfig(config: AccountConfig): void {
	writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
}

function accountByName(name: string | undefined): AccountDefinition | undefined {
	if (!name) return undefined;
	const normalized = name.toLowerCase();
	return ACCOUNTS.find(account => account.name === normalized || account.label.toLowerCase() === normalized);
}

function identityKeyFor(config: AccountConfig, account: AccountName): string | undefined {
	if (account === "personal") return config.personalIdentityKey;
	if (account === "work") return config.workIdentityKey;
	return undefined;
}

function setIdentityKey(config: AccountConfig, account: AccountName, identityKey: string): AccountConfig {
	if (account === "personal") return { ...config, personalIdentityKey: identityKey };
	if (account === "work") return { ...config, workIdentityKey: identityKey };
	return config;
}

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
	let next = config;
	const used = new Set([config.personalIdentityKey, config.workIdentityKey].filter((key): key is string => Boolean(key)));
	const unbound = keys.filter(key => !used.has(key));
	if (!next.personalIdentityKey && unbound.length === 1) {
		next = { ...next, personalIdentityKey: unbound[0] };
		used.add(unbound[0]);
	}
	const remaining = keys.filter(key => !used.has(key));
	if (!next.workIdentityKey && remaining.length === 1) {
		next = { ...next, workIdentityKey: remaining[0] };
	}
	if (next !== config) writeConfig(next);
	return next;
}

// OMP moves a spent Claude session to any other stored login by itself, which
// would mix Work and Personal. Holding each session to the picked login makes a
// spent plan end the turn, and the limit prompt below asks what to do instead.
const sessionHolds = new Map<string, symbol>();

function holdSessionToAccount(ctx: ExtensionContext, account: AccountDefinition, config: AccountConfig): void {
	const identityKey = account.provider === "anthropic" ? identityKeyFor(config, account.name) : undefined;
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

function defaultModelFor(config: AccountConfig, account: AccountDefinition): string {
	return config.defaultModels[account.name] ?? account.defaultModel;
}

function accountModel(account: AccountDefinition, ctx: ExtensionContext, config: AccountConfig): OmpModel | undefined {
	const modelRef = defaultModelFor(config, account);
	return ctx.models.resolve(modelRef) ?? ctx.modelRegistry.find(account.provider, modelRef.slice(account.provider.length + 1));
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

async function snapshotAccounts(ctx: ExtensionContext, timeoutMs: number): Promise<AccountSnapshot> {
	const loggedIn = new Set(anthropicIdentityKeys(ctx));
	const reportsPromise = reportsWithin(ctx, timeoutMs);
	const openRouterPromise = (async () => {
		const key = await ctx.modelRegistry.getApiKeyForProvider("openrouter").catch(() => undefined);
		if (!key) return { loggedIn: false, credits: undefined };
		const credits = await sharedOpenRouterCredits(key, timeoutMs);
		return { loggedIn: true, credits };
	})();
	const [reports, openRouter] = await Promise.all([reportsPromise, openRouterPromise]);
	return { reports, loggedIn, openRouter: openRouter.credits, openRouterLoggedIn: openRouter.loggedIn };
}

function claudeUsageFor(
	config: AccountConfig,
	account: AccountDefinition,
	snapshot: AccountSnapshot,
): ClaudeAccountUsage | undefined {
	const identityKey = identityKeyFor(config, account.name);
	if (!identityKey) return undefined;
	return claudeAccountUsage(snapshot.reports, identityKey, accountModelId(config, account));
}

function accountUsageText(config: AccountConfig, account: AccountDefinition, snapshot: AccountSnapshot): string {
	if (account.provider === "openrouter") {
		if (!snapshot.openRouterLoggedIn) return "not logged in";
		if (!snapshot.openRouter) return "credits unavailable";
		return `$${snapshot.openRouter.left.toFixed(2)} left`;
	}
	const identityKey = identityKeyFor(config, account.name);
	if (!identityKey) return "not bound";
	if (!snapshot.loggedIn.has(identityKey)) return "login missing";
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
	return `${active}${accountUsageText(config, account, snapshot)} · ${defaultModelFor(config, account)}`;
}

async function accountStatusLines(ctx: ExtensionContext, config: AccountConfig): Promise<string[]> {
	const snapshot = await snapshotAccounts(ctx, STATUS_PROBE_MS);
	const lines = [
		`Active account: ${config.activeAccount}`,
		`External fix spend: ${config.allowExternalFixSpend ? "on" : "off"}`,
	];
	for (const account of ACCOUNTS) {
		const active = config.activeAccount === account.name ? " (active)" : "";
		lines.push("", `${account.label}${active}`);
		if (account.provider === "openrouter") {
			if (!snapshot.openRouterLoggedIn) {
				lines.push("  Login: missing (run /login openrouter)");
			} else if (!snapshot.openRouter) {
				lines.push("  Credits: unavailable");
			} else {
				const { total, used, left } = snapshot.openRouter;
				lines.push(`  Credits: $${left.toFixed(2)} left of $${total.toFixed(2)} ($${used.toFixed(2)} used)`);
			}
		} else {
			const identityKey = identityKeyFor(config, account.name);
			const usage = claudeUsageFor(config, account, snapshot);
			if (!identityKey) {
				lines.push("  Login: not bound (run /account bind <identity key>)");
			} else if (!snapshot.loggedIn.has(identityKey)) {
				lines.push(`  Login: missing for ${identityKey} (run /login anthropic)`);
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
		}
		lines.push(`  Default: ${defaultModelFor(config, account)}`);
		lines.push(`  Lint fix: ${config.replyFixModels[account.name] ?? "off"}`);
	}
	return lines;
}

async function switchAccount(pi: ExtensionAPI, ctx: ExtensionContext, account: AccountDefinition): Promise<boolean> {
	const config = autoBindClaudeAccounts(ctx, { ...readConfig(), activeAccount: account.name });
	writeConfig(config);
	holdSessionToAccount(ctx, account, config);
	pi.events.emit(ACCOUNT_CHANGED, account.name);
	const model = accountModel(account, ctx, config);
	const modelRef = defaultModelFor(config, account);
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

function writeAccountModel(config: AccountConfig, account: AccountDefinition, model: string): AccountConfig {
	return { ...config, defaultModels: { ...config.defaultModels, [account.name]: model } };
}

function writeFixModel(config: AccountConfig, account: AccountDefinition, model: string): AccountConfig {
	return { ...config, replyFixModels: { ...config.replyFixModels, [account.name]: model } };
}

async function handleAccount(pi: ExtensionAPI, ctx: ExtensionContext, args: string): Promise<void> {
	const parts = args.trim().split(/\s+/).filter(Boolean);
	const config = readConfig();
	if (parts[0] === "status") {
		ctx.ui.notify((await accountStatusLines(ctx, config)).join("\n"), "info");
		return;
	}
	if ((parts[0] === "external-fix-spend" || parts[0] === "external-spend") && (parts[1] === "on" || parts[1] === "off")) {
		writeConfig({ ...config, allowExternalFixSpend: parts[1] === "on" });
		ctx.ui.notify(`External fix spend ${parts[1]}.`, "info");
		return;
	}
	if ((parts[0] === "model" || parts[0] === "default-model") && parts[1] && parts[2]) {
		const account = accountByName(parts[1]);
		if (!account) {
			ctx.ui.notify("Pick openrouter, personal, or work.", "warning");
			return;
		}
		writeConfig(writeAccountModel(config, account, parts.slice(2).join(" ")));
		ctx.ui.notify(`${account.label} default model set.`, "info");
		return;
	}
	if ((parts[0] === "fix-model" || parts[0] === "lint-model") && parts[1] && parts[2]) {
		const account = accountByName(parts[1]);
		if (!account) {
			ctx.ui.notify("Pick openrouter, personal, or work.", "warning");
			return;
		}
		writeConfig(writeFixModel(config, account, parts.slice(2).join(" ")));
		ctx.ui.notify(`${account.label} lint fix model set.`, "info");
		return;
	}
	if (parts[0] === "bind" && parts[1] && parts[2]) {
		const account = accountByName(parts[1]);
		if (!account || account.provider !== "anthropic") {
			ctx.ui.notify("Bind Personal or Work to an `omp usage accounts` identity key.", "warning");
			return;
		}
		writeConfig(setIdentityKey(config, account.name, parts.slice(2).join(" ")));
		ctx.ui.notify(`${account.label} bound.`, "info");
		return;
	}
	const named = accountByName(parts[0]);
	if (named) {
		await switchAccount(pi, ctx, named);
		return;
	}
	const snapshot = await snapshotAccounts(ctx, USAGE_PROBE_MS);
	const choice = await ctx.ui.select(
		"Account",
		ACCOUNTS.map(account => ({ label: account.label, description: accountDescription(config, account, snapshot) })),
	);
	const picked = accountByName(choice);
	if (picked) await switchAccount(pi, ctx, picked);
}

async function handleModel(pi: ExtensionAPI, ctx: ExtensionContext, query: string | undefined): Promise<void> {
	const config = autoBindClaudeAccounts(ctx, readConfig());
	const account = accountByName(config.activeAccount) ?? ACCOUNTS[0];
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
	const headroom = (name: AccountName) => {
		const identityKey = identityKeyFor(config, name);
		return identityKey ? headroomFor(ctx, reports, identityKey, modelId) : undefined;
	};
	const resetsAt = headroom(account.name)?.resetsAt ?? (retryMs ? Date.now() + retryMs : undefined);
	const other = ACCOUNTS.find(c => c.provider === "anthropic" && c.name !== account.name && identityKeyFor(config, c.name));
	const otherLeft = other ? headroom(other.name) : undefined;
	const openRouter = ACCOUNTS.find(c => c.provider === "openrouter");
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
		const account = accountByName(config.activeAccount) ?? ACCOUNTS[0];
		holdSessionToAccount(ctx, account, config);
	});

	pi.on("session_stop", (event, ctx) => {
		const message = event.last_assistant_message;
		if (!ctx.hasUI || message?.role !== "assistant" || message.stopReason !== "error") return undefined;
		const errorText = message.errorMessage ?? "";
		if (!matchesUsageLimitText(errorText) && !/\b429\b|rate.?limit/i.test(errorText)) return undefined;
		const account = accountByName(readConfig().activeAccount);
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
		description: "Switch account: /account [openrouter|personal|work]",
		getArgumentCompletions: prefix => ACCOUNTS
			.filter(account => account.name.startsWith(prefix.toLowerCase()))
			.map(account => ({ value: account.name, label: account.label })),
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
