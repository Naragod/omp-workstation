import { resolveUsedFraction, type UsageHistoryEntry, type UsageLimit, type UsageReport } from "@oh-my-pi/pi-ai";

// Plan headroom for one Claude login, read from OMP's usage reports. Shared by
// the footer (`% plan left`), the account switcher (the limit prompt), and the
// `/account` listing.

export interface ClaudeHeadroom {
	percentLeft: number;
	/** When the tightest window resets, epoch ms, if the report says. */
	resetsAt?: number;
}

export interface ClaudeWindowLeft {
	label: string;
	percentLeft: number;
	resetsAt?: number;
}

// Same key shape `resolveCredentialIdentityKey` gives the org-scoped Claude logins.
export function reportIdentityKey(report: UsageReport): string | undefined {
	const email = report.metadata?.email;
	const org = report.metadata?.orgId;
	if (typeof email !== "string" || !email) return undefined;
	const base = `email:${email.trim().toLowerCase()}`;
	return typeof org === "string" && org ? `${base}|org:${org.trim()}` : base;
}

// A tier limit (`7d:fable`) caps only the models of that family; shared limits cap them all.
export function limitApplies(limit: UsageLimit, modelId: string): boolean {
	if (limit.scope.modelId) return limit.scope.modelId === modelId;
	if (limit.scope.tier) return modelId.includes(limit.scope.tier);
	return true;
}

// The tightest window that caps this model decides when the plan runs out. Two
// spent windows tie at 0%; the later reset wins, since the plan needs both back.
export function headroomFromLimits(limits: readonly UsageLimit[], modelId: string): ClaudeHeadroom | undefined {
	let tightest: ClaudeHeadroom | undefined;
	for (const limit of limits) {
		const used = limitApplies(limit, modelId) ? resolveUsedFraction(limit) : undefined;
		if (used === undefined) continue;
		const candidate = { percentLeft: Math.max(0, 100 - used * 100), resetsAt: limit.window?.resetsAt };
		if (!tightest || candidate.percentLeft < tightest.percentLeft) {
			tightest = candidate;
			continue;
		}
		if (candidate.percentLeft === tightest.percentLeft && (candidate.resetsAt ?? 0) > (tightest.resetsAt ?? 0)) {
			tightest = candidate;
		}
	}
	return tightest;
}

export function claudeHeadroom(
	reports: readonly UsageReport[],
	identityKey: string,
	modelId: string,
): ClaudeHeadroom | undefined {
	const report = reports.find(candidate => reportIdentityKey(candidate) === identityKey);
	if (!report) return undefined;
	return headroomFromLimits(report.limits, modelId);
}

export function claudeWindowsLeft(report: UsageReport): ClaudeWindowLeft[] {
	const windows: ClaudeWindowLeft[] = [];
	for (const limit of report.limits) {
		const used = resolveUsedFraction(limit);
		if (used === undefined) continue;
		windows.push({
			label: limit.label,
			percentLeft: Math.max(0, 100 - used * 100),
			resetsAt: limit.window?.resetsAt,
		});
	}
	return windows.sort((left, right) => left.percentLeft - right.percentLeft);
}

function identityEmail(identityKey: string): string | undefined {
	const match = /^email:([^|]+)/.exec(identityKey);
	return match?.[1]?.trim().toLowerCase() || undefined;
}

// The live usage endpoint can be rate-limited at the same moment the plan is.
// OMP's durable history still holds the last snapshot per window, so the limit
// prompt can name a reset time without waiting on the network.
export function claudeHeadroomFromHistory(
	entries: readonly UsageHistoryEntry[],
	identityKey: string,
	modelId: string,
): ClaudeHeadroom | undefined {
	const email = identityEmail(identityKey);
	if (!email) return undefined;
	const latest = new Map<string, UsageHistoryEntry>();
	for (const entry of entries) {
		if (entry.provider !== "anthropic") continue;
		if (entry.email?.trim().toLowerCase() !== email) continue;
		const current = latest.get(entry.limitId);
		if (!current || entry.recordedAt > current.recordedAt) latest.set(entry.limitId, entry);
	}
	const limits: UsageLimit[] = [];
	for (const entry of latest.values()) {
		const [, windowId, ...tierParts] = entry.limitId.split(":");
		const tier = tierParts.join(":");
		limits.push({
			id: entry.limitId,
			label: entry.label,
			scope: tier ? { provider: "anthropic", tier } : { provider: "anthropic", windowId, shared: true },
			window: { id: windowId ?? "", label: entry.windowLabel ?? windowId ?? "", resetsAt: entry.resetsAt },
			amount: { usedFraction: entry.usedFraction, unit: "percent" },
			status: entry.status,
		});
	}
	return headroomFromLimits(limits, modelId);
}
