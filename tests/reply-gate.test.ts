import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const script = join(import.meta.dir, "..", "reply_rules.py");

function lint(text: string, args: string[] = []): { code: number; output: string } {
	const result = Bun.spawnSync(["python3", script, ...args], {
		stdin: new TextEncoder().encode(text),
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(result.stderr.toString()).toBe("");
	return { code: result.exitCode, output: result.stdout.toString() };
}

describe("reply gate lint settings", () => {
	test("standard reports warnings without blocking, strict blocks them", () => {
		const draft = "This is not good.\n";
		const standard = lint(draft, ["--strictness", "standard"]);
		expect(standard.code).toBe(0);
		expect(standard.output).toContain("WARN: Negative framing");

		const strict = lint(draft, ["--strictness", "strict"]);
		expect(strict.code).toBe(1);
		expect(strict.output).toContain("Negative framing");
	});

	test("grade sets the reading ceiling and relaxed skips measured checks", () => {
		const draft = "This sentence contains numerous multisyllabic words that elevate the reading grade substantially.\n";
		expect(lint(draft, ["--grade", "5"]).code).toBe(1);
		expect(lint(draft, ["--grade", "16"]).code).toBe(0);
		expect(lint(draft, ["--strictness", "relaxed"]).code).toBe(0);
	});

	test("the contract names the configured grade and strictness", () => {
		const result = Bun.spawnSync(["python3", script, "--list", "--grade", "8", "--strictness", "strict"], {
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(result.exitCode).toBe(0);
		const output = result.stdout.toString();
		expect(output).toContain("grade 8 max");
		expect(output).toContain("STRICTNESS: strict");
	});
	test("non-English skips English word checks and the reading grade", () => {
		const draft = "This is very important.\n";
		expect(lint(draft).code).toBe(1);

		const spanish = lint(draft, ["--language", "Spanish"]);
		expect(spanish.code).toBe(0);
		expect(spanish.output.trim()).toBe("OK");

		const dashed = lint("Hola — qué tal.\n", ["--language", "Spanish"]);
		expect(dashed.code).toBe(1);
		expect(dashed.output).toContain("dash");
	});

	test("the contract names the configured language", () => {
		const result = Bun.spawnSync(["python3", script, "--list", "--language", "Spanish"], {
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(result.exitCode).toBe(0);
		const output = result.stdout.toString();
		expect(output).toContain("LANGUAGE: Spanish");
		expect(output).toContain("English word checks and the Flesch-Kincaid grade are off.");
	});
});