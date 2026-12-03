import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fetchOpenRouterCredits, type OpenRouterCredits } from "./account-usage";

// Every OMP window reads the same account-wide OpenRouter total left. One
// window refreshes the cache; the rest follow it through the file watcher, so
// parallel sessions never show different `$ left` numbers.

export interface SharedOpenRouterCredits extends OpenRouterCredits {
	fetchedAt: number;
}

const CACHE_DIR = join(homedir(), ".omp", "agent", "cache");
const CACHE_PATH = join(CACHE_DIR, "openrouter-credits.json");
const LOCK_PATH = join(CACHE_DIR, "openrouter-credits.lock");
const CACHE_TTL_MS = 20_000;
const LOCK_STALE_MS = 30_000;

function readCache(): SharedOpenRouterCredits | undefined {
	try {
		const raw = JSON.parse(readFileSync(CACHE_PATH, "utf8")) as Partial<SharedOpenRouterCredits>;
		if (
			typeof raw.fetchedAt !== "number" ||
			typeof raw.left !== "number" ||
			typeof raw.percentLeft !== "number"
		) {
			return undefined;
		}
		return raw as SharedOpenRouterCredits;
	} catch {
		return undefined;
	}
}

function writeCache(credits: SharedOpenRouterCredits): void {
	mkdirSync(CACHE_DIR, { recursive: true });
	const tmp = `${CACHE_PATH}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(credits), { mode: 0o600 });
	renameSync(tmp, CACHE_PATH);
}

function releaseLock(): void {
	try {
		unlinkSync(LOCK_PATH);
	} catch {
		// Another process already cleared it.
	}
}

function acquireLock(): boolean {
	try {
		mkdirSync(CACHE_DIR, { recursive: true });
		const fd = openSync(LOCK_PATH, "wx");
		writeFileSync(fd, String(process.pid), { mode: 0o600 });
		closeSync(fd);
		return true;
	} catch {
		try {
			if (Date.now() - statSync(LOCK_PATH).mtimeMs > LOCK_STALE_MS) {
				unlinkSync(LOCK_PATH);
				return acquireLock();
			}
		} catch {
			// The lock vanished between open and stat; let the caller retry later.
		}
		return false;
	}
}

async function waitForCache(timeoutMs: number, afterFetchedAt = -1): Promise<SharedOpenRouterCredits | undefined> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		await Bun.sleep(100);
		const cached = readCache();
		if (cached && cached.fetchedAt > afterFetchedAt) return cached;
	}
	return undefined;
}

export function readSharedOpenRouterCredits(): SharedOpenRouterCredits | undefined {
	return readCache();
}

export async function sharedOpenRouterCredits(
	key: string,
	timeoutMs = 8_000,
	options: { force?: boolean } = {},
): Promise<SharedOpenRouterCredits | undefined> {
	const cached = readCache();
	if (!options.force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;
	if (!acquireLock()) {
		if (cached && !options.force) return cached;
		const after = options.force ? (cached?.fetchedAt ?? -1) : -1;
		const waited = await waitForCache(timeoutMs, after);
		return waited ?? cached;
	}
	try {
		const fresh = await fetchOpenRouterCredits(key, timeoutMs);
		const fetchedAt = Math.max(Date.now(), (cached?.fetchedAt ?? 0) + 1);
		const shared = { ...fresh, fetchedAt };
		writeCache(shared);
		return shared;
	} catch {
		return cached;
	} finally {
		releaseLock();
	}
}

export function watchOpenRouterCredits(onChange: () => void): () => void {
	try {
		mkdirSync(CACHE_DIR, { recursive: true });
		const watcher = watch(CACHE_DIR, (_event, filename) => {
			if (filename?.toString() === "openrouter-credits.json") onChange();
		});
		return () => watcher.close();
	} catch {
		return () => {};
	}
}