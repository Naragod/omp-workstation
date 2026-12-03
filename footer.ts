import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageReport } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { claudeHeadroom } from "./claude-usage";
import {
	readSharedOpenRouterCredits,
	sharedOpenRouterCredits,
	watchOpenRouterCredits,
	type SharedOpenRouterCredits,
} from "./openrouter-credits";
import { readSubagentUsage, subagentSessionPath, type SubagentUsage } from "./subagent-usage";

// One line in OMP's `status` slot, right side of the bar after the context gauge:
//   6% ─── 1M  Opus 5.5 · high · 40% plan left · Work
//   6% ─── 1M  Ergo 1.0 · $4.20 left · $0.76 spent · OpenRouter
// OMP gives extensions one text slot, sorted by key, so this file owns the whole line.
// The model leads so the gauge's window label (`1M`) reads as that model's context.

type AccountName = "openrouter" | "personal" | "work";

interface ActiveAccount {
	name: AccountName;
	/** `/account bind` key, `email:<email>|org:<org>`, for the Claude accounts. */
	identityKey?: string;
}

const ACCOUNT_CONFIG_PATH = join(homedir(), ".omp", "agent", "account-switcher.json");
const STATUS_KEY = "footer";
const REFRESH_MS = 5 * 60_000;
// `account-switcher.ts` emits this after `/account` changes the active account.
const ACCOUNT_CHANGED = "account-switcher:changed";

// 256-color SGR codes. OMP keeps SGR in `setStatus` text; `39` hands the color back to the bar.
const BLUE = 39;
const ORANGE = 208;
const GREEN = 76;
const RED = 203;
// Percent left above which the usage reads green, then orange; at or below the second, red.
const GREEN_ABOVE = 25;
const ORANGE_ABOVE = 5;

interface UsageLeft {
	text: string;
	percentLeft: number;
}

function paint(color: number, text: string): string {
	return `\x1b[38;5;${color}m${text}\x1b[39m`;
}

function usageColor(percentLeft: number): number {
	if (percentLeft > GREEN_ABOVE) return GREEN;
	if (percentLeft > ORANGE_ABOVE) return ORANGE;
	return RED;
}

const ACCOUNT_LABELS: Record<AccountName, string> = {
	openrouter: "OpenRouter",
	personal: "Personal",
	work: "Work",
};

function activeAccount(): ActiveAccount {
	try {
		const raw = JSON.parse(readFileSync(ACCOUNT_CONFIG_PATH, "utf8")) as {
			activeAccount?: string;
			personalIdentityKey?: string;
			workIdentityKey?: string;
		};
		if (raw.activeAccount === "personal") return { name: "personal", identityKey: raw.personalIdentityKey };
		if (raw.activeAccount === "work") return { name: "work", identityKey: raw.workIdentityKey };
	} catch {
		// No config yet: the switcher's default.
	}
	return { name: "openrouter" };
}

function claudeLeftFrom(reports: readonly UsageReport[], identityKey: string, modelId: string): UsageLeft | undefined {
	const headroom = claudeHeadroom(reports, identityKey, modelId);
	if (!headroom) return undefined;
	return { text: `${Math.round(headroom.percentLeft)}% plan left`, percentLeft: headroom.percentLeft };
}

function openRouterLeftFrom(credits: SharedOpenRouterCredits): UsageLeft {
	return { text: `$${credits.left.toFixed(2)} left`, percentLeft: credits.percentLeft };
}

function formatTokens(value: number): string {
	if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
	if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
	return `${value}`;
}

function subagentParts(
	ctx: ExtensionContext,
	usage: SubagentUsage | undefined,
	agentId: string,
): { model: string; context?: string; cost: string } {
	const model = usage?.modelRef ? ctx.models.resolve(usage.modelRef) : undefined;
	const name = (model?.name ?? usage?.modelRef ?? agentId).replace(/^Claude /, "");
	const tokens = usage?.promptTokens;
	const window = model?.contextWindow;
	const context =
		tokens === undefined
			? undefined
			: `${formatTokens(tokens)}${window ? `/${formatTokens(window)}` : ""}${
					window ? ` (${Math.round((tokens / window) * 100)}%)` : ""
				}`;
	return { model: name, context, cost: usage ? `$${usage.cost.toFixed(2)}` : "no usage yet" };
}

export default function footerExtension(pi: ExtensionAPI) {
	// OMP's usage service caches reports across windows and backs off on 429,
	// so every window shares one poll instead of each hitting Anthropic.
	let isMain = false;
	let claudeReports: readonly UsageReport[] = [];
	let openRouter: SharedOpenRouterCredits | undefined;
	let stopWatchingCredits: (() => void) | undefined;
	let latestCtx: ExtensionContext | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let modelTimer: ReturnType<typeof setInterval> | undefined;
	let lifecycle = 0;
	let viewedAgentId: string | undefined;
	let subagentUsage: SubagentUsage | undefined;
	let subagentTimer: ReturnType<typeof setInterval> | undefined;
	let lastModelKey: string | undefined;
	let lastThinking: string | undefined;

	const render = () => {
		const ctx = latestCtx;
		if (!ctx || !isMain) return;
		const parts: string[] = [];
		if (viewedAgentId) {
			const info = subagentParts(ctx, subagentUsage, viewedAgentId);
			parts.push(paint(ORANGE, info.model));
			if (info.context) parts.push(info.context);
			parts.push(subagentUsage ? paint(GREEN, info.cost) : paint(BLUE, info.cost));
			parts.push(paint(BLUE, "Subagent"));
		} else {
			const account = activeAccount();
			const model = ctx.model;
			const name = (model?.name ?? model?.id ?? "no model").replace(/^Claude /, "");
			const thinking = pi.getThinkingLevel();
			const usage =
				account.name === "openrouter"
					? openRouter
						? openRouterLeftFrom(openRouter)
						: undefined
					: account.identityKey
						? claudeLeftFrom(claudeReports, account.identityKey, model?.id ?? "")
						: undefined;
			const isPlan = model?.provider === "anthropic";
			parts.push(paint(ORANGE, name));
			if (thinking && thinking !== "off") parts.push(thinking);
			if (usage) parts.push(paint(usageColor(usage.percentLeft), usage.text));
			// Left is the account-wide total. Spent is this session's own cost.
			if (!isPlan) parts.push(`$${ctx.sessionManager.getUsageStatistics().cost.toFixed(2)} spent`);
			if (isPlan && !usage) parts.push("plan");
			parts.push(paint(BLUE, ACCOUNT_LABELS[account.name]));
		}
		try {
			ctx.ui.setStatus(STATUS_KEY, parts.join(" · "));
		} catch {
			// The session went away.
		}
	};

	const stopSubagentPolling = () => {
		clearInterval(subagentTimer);
		subagentTimer = undefined;
	};

	const refreshSubagent = (ctx: ExtensionContext) => {
		if (!viewedAgentId) {
			subagentUsage = undefined;
			render();
			return;
		}
		const mainFile = ctx.sessionManager.getSessionFile();
		subagentUsage = mainFile ? readSubagentUsage(subagentSessionPath(mainFile, viewedAgentId)) : undefined;
		render();
	};

	const startSubagentPolling = (ctx: ExtensionContext) => {
		stopSubagentPolling();
		subagentTimer = setInterval(() => refreshSubagent(ctx), 3_000);
	};

	const syncCreditsFromCache = () => {
		if (!isMain) return;
		const cached = readSharedOpenRouterCredits();
		if (!cached) return;
		openRouter = cached;
		render();
	};

	const refresh = async () => {
		const ctx = latestCtx;
		if (!ctx || !isMain) return;
		const generation = lifecycle;
		render();
		try {
			if (activeAccount().name === "openrouter") {
				const key = await ctx.modelRegistry.getApiKeyForProvider("openrouter");
				if (key) openRouter = await sharedOpenRouterCredits(key);
			} else {
				const reports = await ctx.modelRegistry.authStorage.usage.reports({ provider: "anthropic" });
				if (reports?.length) claudeReports = reports;
			}
		} catch {
			// Keep the last good reading.
		}
		if (generation === lifecycle) render();
	};

	const pollModel = () => {
		const ctx = latestCtx;
		if (!ctx || !isMain) return;
		const model = ctx.model;
		const key = model ? `${model.provider}/${model.id}` : undefined;
		const thinking = pi.getThinkingLevel();
		if (key === lastModelKey && thinking === lastThinking) return;
		const providerChanged = key?.split("/")[0] !== lastModelKey?.split("/")[0];
		lastModelKey = key;
		lastThinking = thinking;
		if (providerChanged) void refresh();
		render();
	};

	pi.events.on(ACCOUNT_CHANGED, () => {
		if (isMain) void refresh();
	});

	pi.on("session_start", (_event, ctx) => {
		isMain = ctx.agent.kind === "main";
		if (!isMain) return;
		lifecycle += 1;
		latestCtx = ctx;
		viewedAgentId = undefined;
		subagentUsage = undefined;
		stopSubagentPolling();
		stopWatchingCredits?.();
		stopWatchingCredits = watchOpenRouterCredits(syncCreditsFromCache);
		syncCreditsFromCache();
		void refresh();
		clearInterval(timer);
		timer = setInterval(() => void refresh(), REFRESH_MS);
		clearInterval(modelTimer);
		lastModelKey = undefined;
		lastThinking = undefined;
		modelTimer = setInterval(pollModel, 1_000);
	});

	pi.on("turn_start", (_event, ctx) => {
		if (!isMain) return;
		latestCtx = ctx;
		render();
	});

	pi.on("turn_end", (_event, ctx) => {
		if (!isMain) return;
		latestCtx = ctx;
		render();
	});

	pi.on("agent_end", (_event, ctx) => {
		if (!isMain) return;
		latestCtx = ctx;
		void refresh();
	});


	pi.on("agent_view_changed", (event, ctx) => {
		if (!isMain) return;
		viewedAgentId = event.agentId;
		if (viewedAgentId) {
			refreshSubagent(ctx);
			startSubagentPolling(ctx);
			return;
		}
		stopSubagentPolling();
		subagentUsage = undefined;
		render();
	});

	pi.on("session_shutdown", () => {
		isMain = false;
		lifecycle += 1;
		clearInterval(timer);
		clearInterval(modelTimer);
		stopSubagentPolling();
		stopWatchingCredits?.();
		stopWatchingCredits = undefined;
		latestCtx = undefined;
	});

}
