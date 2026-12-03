import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const skipDirs = new Set([".git", "node_modules"]);
const skipFiles = new Set(["scripts/check-privacy.mjs"]);
const patterns = [
	{ name: "macOS home path", regex: /\/Users\/[A-Za-z0-9._-]+/g },
	{ name: "Linux home path", regex: /\/home\/[A-Za-z0-9._-]+/g },
	{ name: "email address", regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi },
	{ name: "account org binding", regex: /\borg:[0-9a-f]{8}-[0-9a-f-]{20,}/gi },
	{ name: "account identity binding", regex: /"(?:personal|work)IdentityKey"\s*:\s*"[^"]+"/g },
	{ name: "private project name", regex: /\bfinance-view\b/g },
	{ name: "personal name", regex: /\bmateo\b|\bnaranjo\b|\bmacanudo\d*\b/gi },
	{ name: "private home path", regex: /~\/personal\//g },
	{ name: "private key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
	{
		name: "API token",
		regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
	},
	{
		name: "session id",
		regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
	},
];

function filesUnder(dir) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!skipDirs.has(entry.name)) files.push(...filesUnder(join(dir, entry.name)));
			continue;
		}
		if (entry.isFile() && !entry.name.endsWith(".tgz")) files.push(join(dir, entry.name));
	}
	return files;
}

const hits = [];
for (const path of filesUnder(root)) {
	const name = relative(root, path);
	if (skipFiles.has(name)) continue;
	const contents = readFileSync(path, "utf8");
	if (contents.includes("\0")) continue;
	for (const pattern of patterns) {
		for (const match of contents.matchAll(pattern.regex)) {
			hits.push(`${name}: ${pattern.name}: ${match[0]}`);
		}
	}
}

if (hits.length > 0) {
	console.error(hits.join("\n"));
	process.exit(1);
}
console.log("privacy check passed");
