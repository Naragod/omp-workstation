import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// A focused subagent writes its own JSONL beside the main session:
// `<session dir>/<main file stem>/<agentId>.jsonl`. Read it incrementally so
// the footer can show that agent's model, context, and spend while it runs.

export interface SubagentUsage {
	modelRef?: string;
	cost: number;
	promptTokens?: number;
}

type SessionRecord = {
	type?: string;
	model?: string;
	usage?: { cost?: { total?: number } };
	message?: {
		role?: string;
		provider?: string;
		model?: string;
		usage?: {
			input?: number;
			cacheRead?: number;
			cacheWrite?: number;
			cost?: { total?: number };
		};
		contextSnapshot?: { promptTokens?: number };
	};
};

type CacheEntry = {
	size: number;
	mtimeMs: number;
	offset: number;
	partial: string;
	cost: number;
	modelRef?: string;
	promptTokens?: number;
};

const cache = new Map<string, CacheEntry>();

export function subagentSessionPath(mainSessionFile: string, agentId: string): string {
	const stem = basename(mainSessionFile, ".jsonl");
	return join(dirname(mainSessionFile), stem, `${agentId}.jsonl`);
}

function addCost(total: number, value: number | undefined): number {
	return total + (typeof value === "number" && Number.isFinite(value) ? value : 0);
}

function readNewText(path: string, entry: CacheEntry, size: number): string {
	const length = size - entry.offset;
	if (length <= 0) return "";
	const buffer = Buffer.alloc(length);
	const fd = openSync(path, "r");
	try {
		readSync(fd, buffer, 0, length, entry.offset);
	} finally {
		closeSync(fd);
	}
	entry.offset = size;
	return entry.partial + buffer.toString("utf8");
}

function applyRecord(entry: CacheEntry, record: SessionRecord): void {
	if (record.type === "model_change" && typeof record.model === "string") {
		entry.modelRef = record.model;
		return;
	}
	if (record.type === "model_usage") {
		entry.cost = addCost(entry.cost, record.usage?.cost?.total);
		return;
	}
	if (record.type !== "message" || record.message?.role !== "assistant") return;
	const message = record.message;
	entry.cost = addCost(entry.cost, message.usage?.cost?.total);
	if (message.provider && message.model) entry.modelRef = `${message.provider}/${message.model}`;
	const promptTokens = message.contextSnapshot?.promptTokens;
	if (typeof promptTokens === "number" && promptTokens > 0) {
		entry.promptTokens = promptTokens;
		return;
	}
	const promptTotal =
		(message.usage?.input ?? 0) + (message.usage?.cacheRead ?? 0) + (message.usage?.cacheWrite ?? 0);
	if (promptTotal > 0) entry.promptTokens = promptTotal;
}

export function readSubagentUsage(path: string): SubagentUsage | undefined {
	if (!existsSync(path)) return undefined;
	const stat = statSync(path);
	let entry = cache.get(path);
	if (!entry || stat.size < entry.size) {
		entry = { size: 0, mtimeMs: 0, offset: 0, partial: "", cost: 0 };
		cache.set(path, entry);
	}
	if (stat.size === entry.size && stat.mtimeMs === entry.mtimeMs) {
		return { modelRef: entry.modelRef, cost: entry.cost, promptTokens: entry.promptTokens };
	}
	const text = readNewText(path, entry, stat.size);
	const lines = text.split("\n");
	entry.partial = lines.pop() ?? "";
	for (const line of lines) {
		if (!line.trim()) continue;
		try {
			applyRecord(entry, JSON.parse(line) as SessionRecord);
		} catch {
			// A half-written line is picked up on the next read.
		}
	}
	entry.size = stat.size;
	entry.mtimeMs = stat.mtimeMs;
	return { modelRef: entry.modelRef, cost: entry.cost, promptTokens: entry.promptTokens };
}