import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("footer usage", () => {
	test("shows account-wide credit left and per-session spend", () => {
		const home = mkdtempSync(join(tmpdir(), "omp-footer-"));
		try {
			const result = Bun.spawnSync(["bun", join(import.meta.dir, "footer-fixture.ts")], {
				env: { ...process.env, HOME: home },
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(result.stderr.toString()).toBe("");
			expect(result.exitCode).toBe(0);
			const status = result.stdout.toString();
			expect(status).toContain("$52.53 left");
			expect(status).toContain("$0.76 spent");
			expect(status).not.toContain("$47.47 spent");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
	test("shows a custom account label", () => {
		const home = mkdtempSync(join(tmpdir(), "omp-footer-custom-"));
		try {
			const result = Bun.spawnSync(["bun", join(import.meta.dir, "footer-custom-fixture.ts")], {
				env: { ...process.env, HOME: home },
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(result.stderr.toString()).toBe("");
			expect(result.exitCode).toBe(0);
			const status = result.stdout.toString();
			expect(status).toContain("LiteLLM");
			expect(status).toContain("$0.42 spent");
			expect(status).not.toContain("OpenRouter");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
	test("refreshes credits after a turn even when the cache is fresh", () => {
		const home = mkdtempSync(join(tmpdir(), "omp-footer-refresh-"));
		try {
			const result = Bun.spawnSync(["bun", join(import.meta.dir, "footer-refresh-fixture.ts")], {
				env: { ...process.env, HOME: home },
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(result.stderr.toString()).toBe("");
			expect(result.exitCode).toBe(0);
			const { before, after, fetchCalls } = JSON.parse(result.stdout.toString()) as {
				before: string;
				after: string;
				fetchCalls: number;
			};
			expect(before).toContain("$1.00 left");
			expect(after).toContain("$75.00 left");
			expect(fetchCalls).toBe(1);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});
