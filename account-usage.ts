import type { UsageReport } from "@oh-my-pi/pi-ai";
import {
	claudeWindowsLeft,
	headroomFromLimits,
	reportIdentityKey,
	type ClaudeHeadroom,
	type ClaudeWindowLeft,
} from "./claude-usage";

// One read of what an account has left, shared by `/account` and the limit
// prompt. Claude reports plan windows; OpenRouter reports dollars.

export interface OpenRouterCredits {
	left: number;
	percentLeft: number;
}

export interface ClaudeAccountUsage {
	identityKey: string;
	email?: string;
	plan?: string;
	headroom?: ClaudeHeadroom;
	windows: ClaudeWindowLeft[];
	resetCreditsAvailable: number;
	resetCreditsRedeemable: number;
}

const FETCH_TIMEOUT_MS = 8_000;

function objectField(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null || !(key in value)) return undefined;
	return (value as Record<string, unknown>)[key];
}

function numberField(value: unknown, key: string): number | undefined {
	const field = objectField(value, key);
	return typeof field === "number" ? field : undefined;
}

export async function fetchOpenRouterCredits(key: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<OpenRouterCredits> {
	const response = await fetch("https://openrouter.ai/api/v1/credits", {
		headers: { Authorization: `Bearer ${key}` },
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!response.ok) throw new Error(`OpenRouter credits answered ${response.status}`);
	const data = objectField(await response.json(), "data");
	const total = numberField(data, "total_credits");
	const used = numberField(data, "total_usage");
	if (total === undefined || used === undefined) throw new Error("OpenRouter credits response missing totals");
	const left = total - used;
	return { left, percentLeft: total > 0 ? Math.max(0, (left / total) * 100) : 0 };
}

export function claudeAccountUsage(
	reports: readonly UsageReport[],
	identityKey: string,
	modelId: string,
): ClaudeAccountUsage | undefined {
	const report = reports.find(candidate => reportIdentityKey(candidate) === identityKey);
	if (!report) return undefined;
	const email = report.metadata?.email;
	const plan = report.metadata?.subscriptionPlan;
	return {
		identityKey,
		email: typeof email === "string" ? email : undefined,
		plan: typeof plan === "string" ? plan : undefined,
		headroom: headroomFromLimits(report.limits, modelId),
		windows: claudeWindowsLeft(report),
		resetCreditsAvailable: report.resetCredits?.availableCount ?? 0,
		resetCreditsRedeemable: report.resetCredits?.redeemableCount ?? 0,
	};
}