import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyTemplates, copyManagedSkills, saveTemplates, tokenizePaths } from "../setup";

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
			const agent = join(root, "agent");
			const kit = join(root, "kit");
			mkdirSync(join(agent, "managed-skills", "custom"), { recursive: true });
			mkdirSync(join(agent, "managed-skills", "omp-workstation"), { recursive: true });
			mkdirSync(join(kit, "skills", "omp-workstation"), { recursive: true });
			writeFileSync(join(agent, "managed-skills", "custom", "SKILL.md"), "custom\n");
			writeFileSync(join(agent, "managed-skills", "omp-workstation", "SKILL.md"), "managed\n");
			writeFileSync(join(kit, "skills", "omp-workstation", "SKILL.md"), "package\n");

			expect(copyManagedSkills(agent, kit)).toEqual(["custom"]);
			expect(readFileSync(join(kit, "skills", "custom", "SKILL.md"), "utf8")).toBe("custom\n");
			expect(readFileSync(join(kit, "skills", "omp-workstation", "SKILL.md"), "utf8")).toBe("package\n");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
