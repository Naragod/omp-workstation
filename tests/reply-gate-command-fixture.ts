import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import replyGate from "../reply-gate";

type Script = {
	args?: string;
	selects?: (string | undefined)[];
	inputs?: (string | undefined)[];
};

const script = JSON.parse(process.env.REPLY_GATE_SCRIPT ?? "{}") as Script;

const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
const pi = {
	registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
		commands.set(name, options);
	},
	on: () => {},
	registerAssistantTextRenderer: () => {},
};
replyGate(pi as unknown as Parameters<typeof replyGate>[0]);

const notifications: { message: string; type?: string }[] = [];
const selects: { title: string; options: string[] }[] = [];
const inputs: { title: string; placeholder?: string }[] = [];
let selectIndex = 0;
let inputIndex = 0;

const ctx = {
	agent: { kind: "main" },
	mode: "tui",
	ui: {
		select: async (title: string, options: { label: string }[]) => {
			selects.push({ title, options: options.map(option => option.label) });
			return script.selects?.[selectIndex++];
		},
		input: async (title: string, placeholder?: string) => {
			inputs.push({ title, placeholder });
			return script.inputs?.[inputIndex++];
		},
		notify: (message: string, type?: string) => {
			notifications.push({ message, type });
		},
		setStatus: () => {},
		setWorkingMessage: () => {},
	},
};

const command = commands.get("reply-gate");
if (!command) throw new Error("reply-gate command was not registered");
await command.handler(script.args ?? "", ctx);

let settings = {};
try {
	settings = JSON.parse(readFileSync(join(homedir(), ".omp", "agent", "reply-gate.json"), "utf8"));
} catch {
	// No settings written.
}
console.log(JSON.stringify({ notifications, selects, inputs, settings }));