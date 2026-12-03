import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyTemplates, copyManagedSkills, importClaudeSkills, installSkills, saveTemplates, tokenizePaths } from "../setup";

const SETTINGS = ["account-switcher.json", "config.yml", "mcp.json", "reply-gate.json"];

function scratch(): string {
	return mkdtempSync(join(tmpdir(), "omp-workstation-"));
}

describe("workstation settings", () => {
	test("tokenizePaths points kit files at @KIT@ before home", () => {
		const home = join(tmpdir(), "home");
		const kit = join(home, ".omp", "agent", "kits", "omp-workstation");
		const contents = `${kit}/RULES.md\n${home}/.config`;
		expect(tokenizePaths(contents, kit, home)).toBe("@KIT@/RULES.md\n@HOME@/.config");
	});

	test("saveTemplates and applyTemplates round-trip all four settings", () => {
		const root = scratch();
		try {
			const home = join(root, "home");
			const agent = join(home, ".omp", "agent");
			const kit = join(root, "kit");
			mkdirSync(agent, { recursive: true });
			mkdirSync(join(kit, "templates"), { recursive: true });
			writeFileSync(join(agent, "config.yml"), "setupVersion: 3\n");
			writeFileSync(join(agent, "account-switcher.json"), '{"activeAccount":"work"}\n');
			writeFileSync(
				join(agent, "reply-gate.json"),
				JSON.stringify({ lintScript: join(kit, "reply_rules.py"), rulesPath: join(home, "RULES.md") }),
			);
			writeFileSync(
				join(agent, "mcp.json"),
				JSON.stringify({ mcpServers: { codegraph: { command: "node", args: [join(home, "codegraph.js")] } } }),
			);

			expect(saveTemplates(agent, kit, home).sort()).toEqual(SETTINGS);
			const replyTemplate = readFileSync(join(kit, "templates", "reply-gate.json"), "utf8");
			expect(replyTemplate).toContain("@KIT@/reply_rules.py");
			expect(replyTemplate).toContain("@HOME@/RULES.md");

			const target = join(root, "target");
			mkdirSync(target, { recursive: true });
			writeFileSync(join(target, "config.yml"), "old\n");
			expect(applyTemplates(target, kit, home)).toHaveLength(4);
			expect(readFileSync(join(target, "config.yml"), "utf8")).toBe("setupVersion: 3\n");
			expect(readFileSync(join(target, "reply-gate.json"), "utf8")).toContain(join(kit, "reply_rules.py"));
			expect(readFileSync(join(target, "mcp.json"), "utf8")).toContain(join(home, "codegraph.js"));
			expect(existsSync(join(target, ".workstation-kit-setup"))).toBe(true);
			expect(readdirSync(target).filter(name => name.startsWith("config.yml.bak-"))).toHaveLength(1);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("copyManagedSkills copies custom skills and keeps the kit skill", () => {
		const root = scratch();
		try {
			const home = join(root, "home");
			const agent = join(home, ".omp", "agent");
			const kit = join(root, "kit");
			mkdirSync(join(agent, "managed-skills", "custom"), { recursive: true });
			mkdirSync(join(agent, "managed-skills", "omp-workstation"), { recursive: true });
			mkdirSync(join(kit, "skills", "omp-workstation"), { recursive: true });
			writeFileSync(join(agent, "managed-skills", "custom", "SKILL.md"), "custom\n");
			writeFileSync(join(agent, "managed-skills", "omp-workstation", "SKILL.md"), "managed\n");
			writeFileSync(join(kit, "skills", "omp-workstation", "SKILL.md"), "package\n");

			expect(copyManagedSkills(agent, kit, home)).toEqual(["custom"]);
			expect(readFileSync(join(kit, "skills", "custom", "SKILL.md"), "utf8")).toBe("custom\n");
			expect(readFileSync(join(kit, "skills", "omp-workstation", "SKILL.md"), "utf8")).toBe("package\n");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("copyManagedSkills carries Claude and OMP user skills and drops stale exports", () => {
		const root = scratch();
		try {
			const home = join(root, "home");
			const agent = join(home, ".omp", "agent");
			const kit = join(root, "kit");
			mkdirSync(join(agent, "managed-skills", "managed-skill"), { recursive: true });
			mkdirSync(join(home, ".claude", "skills", "claude-skill"), { recursive: true });
			mkdirSync(join(home, ".claude", "skills", ".trash"), { recursive: true });
			mkdirSync(join(agent, "skills", "omp-skill"), { recursive: true });
			writeFileSync(join(agent, "managed-skills", "managed-skill", "SKILL.md"), "managed\n");
			writeFileSync(join(home, ".claude", "skills", "claude-skill", "SKILL.md"), "claude\n");
			writeFileSync(join(agent, "skills", "omp-skill", "SKILL.md"), "omp\n");

			expect(copyManagedSkills(agent, kit, home).sort()).toEqual(["claude-skill", "managed-skill", "omp-skill"]);
			expect(readFileSync(join(kit, "skills", "claude-skill", "SKILL.md"), "utf8")).toBe("claude\n");
			expect(existsSync(join(kit, "skills", ".trash"))).toBe(false);

			rmSync(join(agent, "skills", "omp-skill"), { recursive: true, force: true });
			expect(copyManagedSkills(agent, kit, home).sort()).toEqual(["claude-skill", "managed-skill"]);
			expect(existsSync(join(kit, "skills", "omp-skill"))).toBe(false);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("installSkills copies kit skills into OMP user skills and backs up existing ones", () => {
		const root = scratch();
		try {
			const agent = join(root, "agent");
			const kit = join(root, "kit");
			mkdirSync(join(kit, "skills", "custom"), { recursive: true });
			mkdirSync(join(kit, "skills", "omp-workstation"), { recursive: true });
			mkdirSync(join(agent, "skills", "custom"), { recursive: true });
			writeFileSync(join(kit, "skills", "custom", "SKILL.md"), "new\n");
			writeFileSync(join(kit, "skills", "omp-workstation", "SKILL.md"), "package\n");
			writeFileSync(join(agent, "skills", "custom", "SKILL.md"), "old\n");

			expect(installSkills(agent, kit)).toEqual(["custom"]);
			expect(readFileSync(join(agent, "skills", "custom", "SKILL.md"), "utf8")).toBe("new\n");
			expect(existsSync(join(agent, "skills", "omp-workstation"))).toBe(false);
			const backups = readdirSync(join(agent, "skills")).filter(name => name.startsWith("custom.bak-"));
			expect(backups).toHaveLength(1);
			expect(readFileSync(join(agent, "skills", backups[0], "SKILL.md"), "utf8")).toBe("old\n");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	test("importClaudeSkills copies Claude Code skills into OMP and backs up existing ones", () => {
		const root = scratch();
		try {
			const home = join(root, "home");
			const agent = join(home, ".omp", "agent");
			mkdirSync(join(home, ".claude", "skills", "claude-skill"), { recursive: true });
			mkdirSync(join(agent, "skills", "claude-skill"), { recursive: true });
			writeFileSync(join(home, ".claude", "skills", "claude-skill", "SKILL.md"), "claude\n");
			writeFileSync(join(agent, "skills", "claude-skill", "SKILL.md"), "old\n");

			expect(importClaudeSkills(agent, home)).toEqual(["claude-skill"]);
			expect(readFileSync(join(agent, "skills", "claude-skill", "SKILL.md"), "utf8")).toBe("claude\n");
			const backups = readdirSync(join(agent, "skills")).filter(name => name.startsWith("claude-skill.bak-"));
			expect(backups).toHaveLength(1);
			expect(readFileSync(join(agent, "skills", backups[0], "SKILL.md"), "utf8")).toBe("old\n");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("skill import follows symlinked Claude skill folders", () => {
		const root = scratch();
		try {
			const home = join(root, "home");
			const agent = join(home, ".omp", "agent");
			const real = join(root, "real-skill");
			mkdirSync(real, { recursive: true });
			mkdirSync(join(home, ".claude", "skills"), { recursive: true });
			writeFileSync(join(real, "SKILL.md"), "linked\n");
			symlinkSync(real, join(home, ".claude", "skills", "linked-skill"), "dir");

			expect(importClaudeSkills(agent, home)).toEqual(["linked-skill"]);
			const target = join(agent, "skills", "linked-skill");
			expect(lstatSync(target).isSymbolicLink()).toBe(false);
			expect(readFileSync(join(target, "SKILL.md"), "utf8")).toBe("linked\n");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("copyManagedSkills reads Claude skills from CLAUDE_CONFIG_DIR", () => {
		const root = scratch();
		const previous = process.env.CLAUDE_CONFIG_DIR;
		try {
			const home = join(root, "home");
			const agent = join(home, ".omp", "agent");
			const kit = join(root, "kit");
			const claude = join(root, "claude-config");
			mkdirSync(join(claude, "skills", "custom-claude"), { recursive: true });
			writeFileSync(join(claude, "skills", "custom-claude", "SKILL.md"), "custom\n");
			process.env.CLAUDE_CONFIG_DIR = claude;

			expect(copyManagedSkills(agent, kit, home)).toEqual(["custom-claude"]);
			expect(readFileSync(join(kit, "skills", "custom-claude", "SKILL.md"), "utf8")).toBe("custom\n");
		} finally {
			if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
			else process.env.CLAUDE_CONFIG_DIR = previous;
			rmSync(root, { recursive: true, force: true });
		}
	});
});
