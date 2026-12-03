import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
type Account = {
	name: string;
	label: string;
	provider: string;
	defaultModel: string;
	identityKey?: string;
};

type AccountConfig = {
	activeAccount: string;
	accounts: Account[];
};

const fixture = join(import.meta.dir, "accounts-fixture.ts");

function scratch(): string {
	return mkdtempSync(join(tmpdir(), "omp-accounts-"));
}

function writeConfig(home: string, value: unknown): void {
	const agent = join(home, ".omp", "agent");
	mkdirSync(agent, { recursive: true });
	writeFileSync(join(agent, "account-switcher.json"), `${JSON.stringify(value)}\n`);
}

function run<T>(home: string, mode: string): T {
	const result = Bun.spawnSync(["bun", fixture, mode], {
		env: { ...process.env, HOME: home },
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(result.stderr.toString()).toBe("");
	expect(result.exitCode).toBe(0);
	return JSON.parse(result.stdout.toString()) as T;
}

describe("account config", () => {
	test("migrates legacy identity keys into the built-in accounts", () => {
		const home = scratch();
		try {
			writeConfig(home, {
				activeAccount: "work",
				personalIdentityKey: "email:person|org:one",
				workIdentityKey: "email:worker|org:two",
			});
			const config = run<AccountConfig>(home, "migrate");
			expect(config.accounts.map(account => account.name)).toEqual(["openrouter", "personal", "work"]);
			expect(config.accounts.find(account => account.name === "personal")?.identityKey).toBe(
				"email:person|org:one",
			);
			expect(config.accounts.find(account => account.name === "work")?.identityKey).toBe(
				"email:worker|org:two",
			);
			expect(config.activeAccount).toBe("work");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("round-trips a LiteLLM account and uses its model for reply fixes", () => {
		const home = scratch();
		try {
			writeConfig(home, { activeAccount: "openrouter" });
			const { reread, fix } = run<{ reread: AccountConfig; fix: string }>(home, "custom");
			const account = reread.accounts.find(candidate => candidate.name === "litellm");
			expect(account).toEqual({
				name: "litellm",
				label: "LiteLLM",
				provider: "litellm",
				defaultModel: "litellm/claude-opus-5-5",
			});
			expect(reread.activeAccount).toBe("litellm");
			expect(fix).toBe("litellm/claude-opus-5-5");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("keeps a deleted built-in account deleted", () => {
		const home = scratch();
		try {
			writeConfig(home, {
				activeAccount: "personal",
				accounts: [
					{ name: "openrouter", label: "OpenRouter", provider: "openrouter", defaultModel: "openrouter/amazon/ergo-1.0" },
					{ name: "personal", label: "Personal", provider: "anthropic", defaultModel: "anthropic/claude-opus-5-5" },
					{ name: "work", label: "Work", provider: "anthropic", defaultModel: "anthropic/claude-opus-5-5" },
				],
			});
			const config = run<AccountConfig>(home, "delete");
			expect(config.accounts.map(account => account.name)).toEqual(["openrouter", "work"]);
			expect(config.activeAccount).toBe("openrouter");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("makes unique command names", () => {
		const home = scratch();
		try {
			writeConfig(home, { activeAccount: "openrouter" });
			expect(run<{ first: string; second: string }>(home, "unique")).toEqual({ first: "litellm", second: "litellm-2" });
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});