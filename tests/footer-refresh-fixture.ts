import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import footerExtension from "../footer";

const home = process.env.HOME;
if (!home) throw new Error("HOME is required");
const agent = join(home, ".omp", "agent");
mkdirSync(join(agent, "cache"), { recursive: true });
writeFileSync(join(agent, "account-switcher.json"), JSON.stringify({ activeAccount: "openrouter" }));
writeFileSync(
	join(agent, "cache", "openrouter-credits.json"),
	JSON.stringify({ left: 1, percentLeft: 1, fetchedAt: Date.now() }),
);

let fetchCalls = 0;
globalThis.fetch = async () => {
	fetchCalls += 1;
	return new Response(JSON.stringify({ data: { total_credits: 100, total_usage: 25 } }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
};

const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
const pi = {
	events: { on: () => {} },
	on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
		handlers.set(name, handler);
	},
	getThinkingLevel: () => "high",
};
footerExtension(pi as unknown as ExtensionAPI);

let status = "";
const ctx = {
	agent: { kind: "main" },
	model: { provider: "openrouter", id: "amazon/ergo-1.0", name: "Ergo 1.0" },
	sessionManager: { getUsageStatistics: () => ({ cost: 0.76 }) },
	ui: {
		setStatus: (_key: string, text: string) => {
			status = text;
		},
	},
	modelRegistry: {
		getApiKeyForProvider: async () => "key",
		authStorage: { usage: { reports: async () => [] } },
	},
};

await handlers.get("session_start")?.({}, ctx);
await Bun.sleep(20);
const before = status;
await handlers.get("agent_end")?.({}, ctx);
await Bun.sleep(50);
console.log(JSON.stringify({ before, after: status, fetchCalls }));
handlers.get("session_shutdown")?.({}, ctx);