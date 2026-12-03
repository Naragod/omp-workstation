import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixture = join(import.meta.dir, "reply-gate-command-fixture.ts");

type RunResult = {
	notifications: { message: string; type?: string }[];
	selects: { title: string; options: string[] }[];
	inputs: { title: string; placeholder?: string }[];
	settings: Record<string, unknown>;
};

function scratch(): string {
	const home = mkdtempSync(join(tmpdir(), "omp-reply-gate-"));
	mkdirSync(join(home, ".omp", "agent"), { recursive: true });
	return home;
}

function run(home: string, script: Record<string, unknown>): RunResult {
	const result = Bun.spawnSync(["bun", fixture], {
		env: { ...process.env, HOME: home, REPLY_GATE_SCRIPT: JSON.stringify(script) },
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(result.stderr.toString()).toBe("");
	expect(result.exitCode).toBe(0);
	return JSON.parse(result.stdout.toString()) as RunResult;
}

describe("reply gate command", () => {
	test("bare /reply-gate opens a menu that toggles the gate", () => {
		const home = scratch();
		try {
			const result = run(home, { selects: ["Turn off", "Done"] });
			expect(result.selects[0].options).toEqual([
				"Turn off",
				"Grade level",
				"Strictness",
				"Language",
				"Status",
				"Done",
			]);
			expect(result.settings.enabled).toBe(false);
			expect(result.notifications.map(note => note.message)).toContain("Reply check off.");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("the menu sets grade, strictness, and language", () => {
		const home = scratch();
		try {
			const result = run(home, {
				selects: ["Grade level", "Strictness", "strict", "Language", "Spanish", "Done"],
				inputs: ["8"],
			});
			expect(result.settings.gradeLevel).toBe(8);
			expect(result.settings.strictness).toBe("strict");
			expect(result.settings.language).toBe("Spanish");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("direct arguments set each value", () => {
		const home = scratch();
		try {
			expect(run(home, { args: "grade 9" }).settings.gradeLevel).toBe(9);
			expect(run(home, { args: "strictness relaxed" }).settings.strictness).toBe("relaxed");
			expect(run(home, { args: "language French" }).settings.language).toBe("French");
			expect(run(home, { args: "off" }).settings.enabled).toBe(false);
			expect(run(home, { args: "on" }).settings.enabled).toBe(true);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("status shows the language", () => {
		const home = scratch();
		try {
			const result = run(home, { args: "status" });
			expect(result.notifications[0].message).toContain("Language: English");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});