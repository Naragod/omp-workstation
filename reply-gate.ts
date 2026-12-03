import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { completeSimple } from "@oh-my-pi/pi-ai";
import type { Model, TextContent } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

type AccountName = "openrouter" | "personal" | "work";

type GateSettings = {
	enabled: boolean;
	model: string;
	lintScript: string;
	rulesPath: string;
	timeoutMs: number;
};

type AccountConfig = {
	activeAccount?: AccountName;
	allowExternalFixSpend?: boolean;
	replyFixModels?: Partial<Record<AccountName, string>>;
};

type LintResult = { passes: boolean; blocks: string[]; output: string };
type ModelRef = { provider: string; modelId: string };

const SETTINGS_PATH = join(homedir(), ".omp", "agent", "reply-gate.json");
const ACCOUNT_SETTINGS_PATH = join(homedir(), ".omp", "agent", "account-switcher.json");
const LOG_PATH = join(homedir(), ".omp", "agent", "reply-gate.log");

const DEFAULTS: GateSettings = {
	enabled: true,
	model: "openrouter/qwen/qwen3.7-flash",
	lintScript: join(import.meta.dir, "reply_rules.py"),
	rulesPath: join(import.meta.dir, "RULES.md"),
	timeoutMs: 15_000,
};

const ACCOUNT_PROVIDERS: Record<AccountName, string> = {
	openrouter: "openrouter",
	personal: "anthropic",
	work: "anthropic",
};

const DEFAULT_REPLY_FIX_MODELS: Record<AccountName, string> = {
	openrouter: "openrouter/qwen/qwen3.7-flash",
	personal: "anthropic/claude-haiku-5-5",
	work: "anthropic/claude-haiku-5-5",
};

const CONTRACT = `# Reply contract
Every reply to the user follows RULES.md: grade 5 reading level at most, plain common words, answer first, one idea per line, short sentences, present tense, active voice, "we" for shared work, real filenames in backticks, no em or en dashes. A checker reads each reply before the user sees it.`;

const FIGURE = /(?<![\w/])\$?\d[\d,.]*(?:\s?(?:ms|s|MB|GB|KB|k|M|%))?/g;
const CODE_SPAN = /`[^`\n]+`/g;
const URL = /https?:\/\/\S+/g;
const GRADE_HINT = "Grade is words per sentence and syllables per word. Keep each sentence under 12 words. Split any sentence with a comma or 'and' into two. Swap words of three or more syllables for one or two syllable words, except names, code, and trade words. Table cells count as sentences.";

function expandHome(path: string): string {
	return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function readJson(path: string): Record<string, unknown> {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	} catch {
		return {};
	}
}

function writeJson(path: string, value: unknown): void {
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function readSettings(): GateSettings {
	const raw = readJson(SETTINGS_PATH);
	return {
		enabled: raw.enabled !== false,
		model: typeof raw.model === "string" ? raw.model : DEFAULTS.model,
		lintScript: expandHome(typeof raw.lintScript === "string" ? raw.lintScript : DEFAULTS.lintScript),
		rulesPath: expandHome(typeof raw.rulesPath === "string" ? raw.rulesPath : DEFAULTS.rulesPath),
		timeoutMs: typeof raw.timeoutMs === "number" ? raw.timeoutMs : DEFAULTS.timeoutMs,
	};
}

function readAccountConfig(): AccountConfig {
	const raw = readJson(ACCOUNT_SETTINGS_PATH);
	const activeAccount = raw.activeAccount === "personal" || raw.activeAccount === "work" || raw.activeAccount === "openrouter"
		? raw.activeAccount
		: undefined;
	const replyFixModels: Partial<Record<AccountName, string>> = {};
	if (typeof raw.replyFixModels === "object" && raw.replyFixModels !== null) {
		const models = raw.replyFixModels;
		if ("openrouter" in models && typeof models.openrouter === "string") replyFixModels.openrouter = models.openrouter;
		if ("personal" in models && typeof models.personal === "string") replyFixModels.personal = models.personal;
		if ("work" in models && typeof models.work === "string") replyFixModels.work = models.work;
	}
	return {
		activeAccount,
		allowExternalFixSpend: raw.allowExternalFixSpend === true,
		replyFixModels,
	};
}

function isInternalSession(ctx: ExtensionContext): boolean {
	return ctx.agent.kind !== "main" || ctx.mode !== "tui";
}

function runLint(script: string, text: string): Promise<LintResult> {
	const { promise, resolve } = Promise.withResolvers<LintResult>();
	const child = spawn("python3", [script], { stdio: ["pipe", "pipe", "pipe"] });
	let output = "";
	child.stdout.on("data", chunk => (output += String(chunk)));
	child.on("error", () => resolve({ passes: true, blocks: [], output: "lint unavailable" }));
	child.on("close", code => {
		const blocks = output
			.split("\n")
			.map(line => line.trim())
			.filter(line => line && line !== "OK" && !line.startsWith("WARN"));
		resolve({ passes: code === 0, blocks, output: output.trim() });
	});
	child.stdin.end(text);
	return promise;
}

function factTokens(text: string): Set<string> {
	return new Set([...(text.match(FIGURE) ?? []), ...(text.match(CODE_SPAN) ?? []), ...(text.match(URL) ?? [])]);
}

function changedFacts(draft: string, rewrite: string): string[] {
	const before = factTokens(draft);
	const after = factTokens(rewrite);
	return [
		...[...before].filter(token => !after.has(token)).map(token => `dropped ${token}`),
		...[...after].filter(token => !before.has(token)).map(token => `added ${token}`),
	];
}

function codeBlocks(text: string): string[] {
	return text.match(/```[\s\S]*?```/g) ?? [];
}

function codeBlocksChanged(draft: string, rewrite: string): boolean {
	const before = codeBlocks(draft);
	const after = codeBlocks(rewrite);
	return before.length !== after.length || before.some((block, index) => block !== after[index]);
}

function rewritePrompt(rules: string, draft: string, current: string, hits: string[]): string {
	return `Rewrite REPLY so every lint hit is gone and it follows RULES. Make the smallest edit that works. Keep every fact, number, filename, link, and code span byte for byte. Keep every fenced code block exactly as it is. Never add a fact, filename, or code span that is not in ORIGINAL. Keep the same headings, bullets, and tables. Return only the rewritten reply.

RULES:
${rules}

LINT HITS:
${hits.map(hit => `- ${hit}`).join("\n")}
${hits.some(hit => hit.startsWith("Reading grade")) ? GRADE_HINT : ""}

ORIGINAL:
${draft}

REPLY:
${current}`;
}

function log(entry: Record<string, unknown>): void {
	try {
		appendFileSync(LOG_PATH, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
	} catch {
		// Logging never blocks a reply.
	}
}

function splitModelRef(ref: string): ModelRef | undefined {
	const slash = ref.indexOf("/");
	if (slash <= 0 || slash === ref.length - 1) return undefined;
	return { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) };
}

function selectedFixModel(settings: GateSettings): string | undefined {
	const accountConfig = readAccountConfig();
	const activeAccount = accountConfig.activeAccount ?? "openrouter";
	const fixModel = accountConfig.replyFixModels?.[activeAccount] ?? DEFAULT_REPLY_FIX_MODELS[activeAccount] ?? settings.model;
	if (fixModel === "off") return undefined;
	const ref = splitModelRef(fixModel);
	if (!ref) return fixModel;
	return accountConfig.allowExternalFixSpend || ref.provider === ACCOUNT_PROVIDERS[activeAccount] ? fixModel : undefined;
}

function textFromAssistant(content: readonly unknown[]): string {
	return content
		.filter((part): part is TextContent => typeof part === "object" && part !== null && "type" in part && part.type === "text" && "text" in part && typeof part.text === "string")
		.map(part => part.text)
		.join("")
		.trim();
}

async function askForFix(ctx: ExtensionContext, modelRef: string, settings: GateSettings, prompt: string): Promise<{ text: string; cost: number }> {
	const ref = splitModelRef(modelRef);
	if (!ref) throw new Error(`Bad reply gate model: ${modelRef}`);
	const model = ctx.modelRegistry.find(ref.provider, ref.modelId) as Model | undefined;
	if (!model) throw new Error(`Model not found: ${modelRef}`);
	const signal = AbortSignal.timeout(settings.timeoutMs);
	const apiKey = await ctx.modelRegistry.getApiKey(model, ctx.sessionManager.getSessionId(), { signal });
	if (!apiKey) throw new Error(`Credential not found for ${ref.provider}`);
	const reply = await completeSimple(
		model,
		{ messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
		{ signal, apiKey, disableReasoning: true, hideThinkingSummary: true, maxTokens: 1600 },
	);
	if (reply.stopReason === "error" || reply.stopReason === "aborted") {
		throw new Error(reply.errorMessage ?? reply.stopReason);
	}
	return { text: textFromAssistant(reply.content), cost: reply.usage?.cost?.total ?? 0 };
}

async function checkText(ctx: ExtensionContext, settings: GateSettings, draft: string): Promise<string> {
	if (!existsSync(settings.lintScript)) return draft;
	const started = Date.now();
	const first = await runLint(settings.lintScript, draft);
	if (first.passes) {
		log({ outcome: "pass", hits: 0, ms: Date.now() - started });
		return draft;
	}

	let rules = "";
	try {
		rules = readFileSync(settings.rulesPath, "utf8");
	} catch {
		log({ outcome: "no-rules", hits: first.blocks });
		return draft;
	}

	const fixModel = selectedFixModel(settings);
	if (!fixModel) {
		log({ outcome: "fix-blocked-by-spend-policy", hits: first.blocks });
		return draft;
	}

	let best = { text: draft, hits: first.blocks };
	let cost = 0;
	ctx.ui.setWorkingMessage("Checking reply");
	try {
		for (let pass = 1; pass <= 2; pass += 1) {
			const fix = await askForFix(ctx, fixModel, settings, rewritePrompt(rules, draft, best.text, best.hits));
			cost += fix.cost;
			if (!fix.text) continue;
			const facts = changedFacts(draft, fix.text);
			const blocksChanged = codeBlocksChanged(draft, fix.text);
			if (facts.length > 0 || blocksChanged) {
				log({ outcome: "fix-rejected", pass, facts, blocksChanged });
				continue;
			}
			const check = await runLint(settings.lintScript, fix.text);
			if (check.passes) {
				log({ outcome: "fixed", pass, hits: first.blocks, cost, ms: Date.now() - started, fixModel });
				// Sorts after the footer's "footer" key, so the mark lands at the end of the line.
				ctx.ui.setStatus("reply", "✓ grade");
				return fix.text;
			}
			if (check.blocks.length < best.hits.length) best = { text: fix.text, hits: check.blocks };
		}
	} catch (error) {
		log({ outcome: "fix-failed", error: String((error as Error)?.message ?? error), hits: first.blocks, fixModel });
		return best.text;
	} finally {
		ctx.ui.setWorkingMessage();
	}
	log({ outcome: "still-failing", hits: best.hits, cost, ms: Date.now() - started, fixModel });
	return best.text;
}

export default function replyGate(pi: ExtensionAPI) {
	pi.registerAssistantTextRenderer(context => {
		if (!readSettings().enabled) return undefined;
		return context.streaming ? "" : undefined;
	});

	pi.on("before_agent_start", (event, ctx) => {
		if (isInternalSession(ctx) || !readSettings().enabled || event.reason !== "prompt") return;
		ctx.ui.setStatus("reply", undefined);
		return { systemPrompt: [...event.systemPrompt, CONTRACT] };
	});

	pi.on("assistant_message", async (event, ctx) => {
		if (isInternalSession(ctx)) return;
		const settings = readSettings();
		if (!settings.enabled) return;
		const message = event.message;
		if (message.stopReason === "error" || message.stopReason === "aborted") return;
		let changed = false;
		const content: typeof message.content = [];
		for (const part of message.content) {
			if (part.type !== "text" || !part.text.trim()) {
				content.push(part);
				continue;
			}
			const text = await checkText(ctx, settings, String(part.text));
			if (text !== part.text) changed = true;
			content.push({ ...part, text });
		}
		return changed ? { content } : undefined;
	});

	pi.registerCommand("reply-gate", {
		description: "Show or change the reply check: /reply-gate [on|off]",
		handler: async (args, ctx) => {
			const choice = args.trim().toLowerCase();
			if (choice === "on" || choice === "off") {
				const settings = { ...readJson(SETTINGS_PATH), enabled: choice === "on" };
				writeJson(SETTINGS_PATH, settings);
				ctx.ui.notify(`Reply check ${choice}.`, "info");
				return;
			}
			const settings = readSettings();
			const fixModel = selectedFixModel(settings) ?? "off";
			ctx.ui.notify(
				[
					`Reply check: ${settings.enabled ? "on" : "off"}`,
					`Fix model: ${fixModel}`,
					`Lint script: ${settings.lintScript}${existsSync(settings.lintScript) ? "" : " (missing)"}`,
					`Rules: ${settings.rulesPath}${existsSync(settings.rulesPath) ? "" : " (missing)"}`,
					`Log: ${LOG_PATH}`,
				].join("\n"),
				"info",
			);
		},
	});
}
