import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

// `/workstation-setup` applies the settings this package ships. The first OMP
// session after a package install offers to apply them. `/workstation-export`
// saves this Mac's settings into the package and packs it for another Mac.

const AGENT_DIR = join(homedir(), ".omp", "agent");
const KIT_DIR = import.meta.dir;
const MARKER_PATH = join(AGENT_DIR, ".workstation-kit-setup");
const PROMPT_PATH = join(AGENT_DIR, ".workstation-kit-prompted");
const TEMPLATE_FILES = ["config.yml", "account-switcher.json", "reply-gate.json", "mcp.json"] as const;

type McpServer = {
	command?: string;
	args?: string[];
};

type McpConfig = {
	mcpServers?: Record<string, McpServer>;
};

function timestamp(): string {
	return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
}

function backup(path: string, stamp: string): void {
	if (!existsSync(path)) return;
	copyFileSync(path, `${path}.bak-${stamp}`);
}

export function tokenizePaths(contents: string, kitDir: string, home: string): string {
	const kitDirs = [
		kitDir,
		join(home, ".omp", "agent", "kits", "omp-workstation"),
		join(home, ".omp", "plugins", "node_modules", "omp-workstation"),
	];
	let tokenized = contents;
	for (const dir of kitDirs) tokenized = tokenized.replaceAll(dir, "@KIT@");
	return tokenized.replaceAll(home, "@HOME@");
}

function rewriteMcp(raw: string): string {
	const config = JSON.parse(raw) as McpConfig;
	const node = Bun.which("node");
	for (const server of Object.values(config.mcpServers ?? {})) {
		const command = server.command ?? "";
		if (!node || !command.endsWith("/node") || existsSync(command)) continue;
		const npm = join(dirname(node), "npm");
		const rootResult = Bun.spawnSync([npm, "root", "-g"]);
		if (rootResult.exitCode !== 0) continue;
		const root = rootResult.stdout.toString().trim();
		server.command = node;
		server.args = (server.args ?? []).map(arg => {
			const match = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)(\/.*)?$/.exec(arg);
			if (!match) return arg;
			const pkg = match[1];
			if (!existsSync(join(root, pkg))) Bun.spawnSync([npm, "install", "-g", pkg]);
			return join(root, pkg) + (match[2] ?? "");
		});
	}
	return `${JSON.stringify(config, null, 2)}\n`;
}

export function applyTemplates(
	agentDir = AGENT_DIR,
	kitDir = KIT_DIR,
	home = homedir(),
): string[] {
	mkdirSync(agentDir, { recursive: true });
	const stamp = timestamp();
	const written: string[] = [];
	for (const name of TEMPLATE_FILES) {
		const source = join(kitDir, "templates", name);
		if (!existsSync(source)) continue;
		const target = join(agentDir, name);
		let contents = readFileSync(source, "utf8")
			.replaceAll("@KIT@", kitDir)
			.replaceAll("@HOME@", home);
		if (name === "mcp.json") contents = rewriteMcp(contents);
		backup(target, stamp);
		writeFileSync(target, contents);
		written.push(target);
	}
	writeFileSync(join(agentDir, ".workstation-kit-setup"), `${stamp}\n`);
	return written;
}

export function saveTemplates(
	agentDir = AGENT_DIR,
	kitDir = KIT_DIR,
	home = homedir(),
): string[] {
	const templateDir = join(kitDir, "templates");
	mkdirSync(templateDir, { recursive: true });
	const saved: string[] = [];
	for (const name of TEMPLATE_FILES) {
		const source = join(agentDir, name);
		if (!existsSync(source)) continue;
		const contents = tokenizePaths(readFileSync(source, "utf8"), kitDir, home);
		writeFileSync(join(templateDir, name), contents);
		saved.push(name);
	}
	return saved;
}

function claudeSkillsDir(home: string): string {
	const configured = process.env.CLAUDE_CONFIG_DIR?.trim();
	if (!configured) return join(home, ".claude", "skills");
	const claudeHome = configured.startsWith("~/") ? join(home, configured.slice(2)) : configured;
	return join(claudeHome, "skills");
}

type CopySkillOptions = {
	backup?: boolean;
	stamp?: string;
};

function copySkillDirs(
	sourceDir: string,
	targetDir: string,
	skip: ReadonlySet<string>,
	options: CopySkillOptions = {},
): string[] {
	if (!existsSync(sourceDir)) return [];
	const copied: string[] = [];
	for (const name of readdirSync(sourceDir)) {
		if (skip.has(name)) continue;
		const source = join(sourceDir, name);
		if (!existsSync(join(source, "SKILL.md"))) continue;
		const target = join(targetDir, name);
		if (options.backup && existsSync(target)) {
			cpSync(target, `${target}.bak-${options.stamp}`, { recursive: true, dereference: true });
		}
		rmSync(target, { recursive: true, force: true });
		cpSync(source, target, { recursive: true, dereference: true });
		copied.push(name);
	}
	return copied;
}

export function copyManagedSkills(
	agentDir = AGENT_DIR,
	kitDir = KIT_DIR,
	home = homedir(),
): string[] {
	const skillsDir = join(kitDir, "skills");
	mkdirSync(skillsDir, { recursive: true });
	const manifestPath = join(skillsDir, "exported-skills.json");
	let previous: string[] = [];
	try {
		previous = JSON.parse(readFileSync(manifestPath, "utf8")) as string[];
	} catch {
		// First export.
	}
	const sources = [
		join(agentDir, "managed-skills"),
		claudeSkillsDir(home),
		join(agentDir, "skills"),
	];
	const skip = new Set(["omp-workstation"]);
	const copied: string[] = [];
	for (const source of sources) {
		for (const name of copySkillDirs(source, skillsDir, skip)) {
			if (!copied.includes(name)) copied.push(name);
		}
	}
	for (const name of previous) {
		if (copied.includes(name) || skip.has(name)) continue;
		rmSync(join(skillsDir, name), { recursive: true, force: true });
	}
	writeFileSync(manifestPath, `${JSON.stringify(copied, null, 2)}\n`);
	return copied;
}

export function installSkills(
	agentDir = AGENT_DIR,
	kitDir = KIT_DIR,
): string[] {
	const skillsDir = join(kitDir, "skills");
	if (!existsSync(skillsDir)) return [];
	const targetDir = join(agentDir, "skills");
	mkdirSync(targetDir, { recursive: true });
	return copySkillDirs(skillsDir, targetDir, new Set(["omp-workstation"]), {
		backup: true,
		stamp: timestamp(),
	});
}

export function importClaudeSkills(
	agentDir = AGENT_DIR,
	home = homedir(),
): string[] {
	const targetDir = join(agentDir, "skills");
	mkdirSync(targetDir, { recursive: true });
	return copySkillDirs(claudeSkillsDir(home), targetDir, new Set(["omp-workstation"]), {
		backup: true,
		stamp: timestamp(),
	});
}

async function runExport(pi: ExtensionAPI, ctx: ExtensionContext, args: string): Promise<void> {
	const withLogins = args.trim().split(/\s+/).includes("--with-logins");
	saveTemplates();
	copyManagedSkills();
	const desktop = join(homedir(), "Desktop");
	mkdirSync(desktop, { recursive: true });
	const npm = Bun.which("npm");
	if (!npm) {
		ctx.ui.notify("npm is missing. Install Node, then run /workstation-export again.", "error");
		return;
	}
	const result = await pi.exec(npm, ["pack", "--json", "--pack-destination", desktop], { cwd: KIT_DIR });
	if (result.code !== 0) {
		ctx.ui.notify(`Package failed: ${result.stderr.trim() || result.stdout.trim()}`, "error");
		return;
	}
	let archive: string;
	try {
		const packed = JSON.parse(result.stdout) as { filename?: string }[];
		const filename = packed[0]?.filename;
		if (!filename) throw new Error("npm pack returned no filename");
		archive = join(desktop, filename);
	} catch {
		ctx.ui.notify(`Package failed: ${result.stdout.trim() || "npm pack returned no filename"}`, "error");
		return;
	}
	let message = `Packed ${archive}. To publish, run npm publish --access public in ${KIT_DIR}. Then install it with: omp plugin install omp-workstation.`;
	if (withLogins) {
		const logins = await pi.exec("omp", ["auth", "export"]);
		if (logins.code !== 0) {
			ctx.ui.notify(`Packed ${archive}, but login export failed: ${logins.stderr.trim()}`, "error");
			return;
		}
		const loginPath = join(desktop, "omp-workstation-logins.json");
		writeFileSync(loginPath, logins.stdout, { mode: 0o600 });
		message += `. Logins saved to ${loginPath}. Keep that file secret and delete it after import.`;
	}
	ctx.ui.notify(message, "info");
}

function applyKit(): { settings: number; skills: number; claudeSkills: number } {
	const written = applyTemplates();
	const claudeSkills = importClaudeSkills();
	const kitSkills = installSkills();
	const skills = new Set([...claudeSkills, ...kitSkills]).size;
	return { settings: written.length, skills, claudeSkills: claudeSkills.length };
}

const CONFIRM_TEXT =
	"This replaces config.yml, account-switcher.json, reply-gate.json, and mcp.json. It installs the kit's skills and your Claude Code skills into ~/.omp/agent/skills. Each existing file is backed up first.";

export default function setupExtension(pi: ExtensionAPI) {
	pi.registerCommand("workstation-setup", {
		description: "Apply the workstation kit's settings to this OMP install",
		handler: async (_args, ctx) => {
			const approved = await ctx.ui.confirm("Apply workstation settings?", CONFIRM_TEXT);
			if (!approved) return;
			const applied = applyKit();
			ctx.ui.notify(
				`Applied ${applied.settings} settings files and ${applied.skills} skills, including ${applied.claudeSkills} from Claude Code. Restart OMP to load them.`,
				"info",
			);
		},
	});

	pi.registerCommand("workstation-export", {
		description: "Pack this OMP setup as a plugin in ~/Desktop. Add --with-logins for a separate login file.",
		handler: async (args, ctx) => {
			await runExport(pi, ctx, args);
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI || existsSync(MARKER_PATH) || existsSync(PROMPT_PATH)) return;
		mkdirSync(AGENT_DIR, { recursive: true });
		writeFileSync(PROMPT_PATH, `${timestamp()}\n`);
		const approved = await ctx.ui.confirm("Apply workstation settings?", CONFIRM_TEXT);
		if (!approved) return;
		const applied = applyKit();
		ctx.ui.notify(
			`Applied ${applied.settings} settings files and ${applied.skills} skills, including ${applied.claudeSkills} from Claude Code. Restart OMP to load them.`,
			"info",
		);
	});
}
