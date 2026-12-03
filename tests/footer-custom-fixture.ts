import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import footerExtension from "../footer";

const home = process.env.HOME;
if (!home) throw new Error("HOME is required");
const agent = join(home, ".omp", "agent");
mkdirSync(join(agent, "cache"), { recursive: true });
writeFileSync(
	join(agent, "account-switcher.json"),
	JSON.stringify({
		activeAccount: "litellm",
		accounts: [
			{
				name: "litellm",
				label: "LiteLLM",
				provider: "litellm",
				defaultModel: "litellm/claude-opus-5-5",
			},
		],
	}),
);

const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
const pi = {
	events: { on: () => {} },
	on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
		handlers.set(name, handler);
	},
	getThinkingLevel: () => "high",
};
footerExtension(pi as unknown as ExtensionAPI);

const ctx = {
	agent: { kind: "main" },
	model: { provider: "litellm", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
	sessionManager: { getUsageStatistics: () => ({ cost: 0.42 }) },
	ui: {
		setStatus: (_key: string, text: string) => process.stdout.write(text),
	},
	modelRegistry: {
		getApiKeyForProvider: async () => "key",
		authStorage: { usage: { reports: async () => [] } },
	},
};

await handlers.get("session_start")?.({}, ctx);
await Bun.sleep(20);
handlers.get("session_shutdown")?.({}, ctx);