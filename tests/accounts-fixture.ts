import { readAccountConfig, removeAccount, replyFixModelFor, uniqueAccountName, writeAccountConfig } from "../accounts";

const mode = process.argv[2];
const config = readAccountConfig();

if (mode === "migrate") {
	console.log(JSON.stringify(config));
} else if (mode === "custom") {
	const account = {
		name: "litellm",
		label: "LiteLLM",
		provider: "litellm",
		defaultModel: "litellm/claude-opus-5-5",
	};
	writeAccountConfig({ ...config, accounts: [...config.accounts, account], activeAccount: account.name });
	const reread = readAccountConfig();
	const saved = reread.accounts.find(candidate => candidate.name === "litellm");
	console.log(JSON.stringify({ reread, fix: saved ? replyFixModelFor(reread, saved) : undefined }));
} else if (mode === "delete") {
	writeAccountConfig(removeAccount(config, "personal"));
	console.log(JSON.stringify(readAccountConfig()));
} else if (mode === "unique") {
	console.log(
		JSON.stringify({
			first: uniqueAccountName("LiteLLM", config.accounts),
			second: uniqueAccountName("LiteLLM", [
				...config.accounts,
				{ name: "litellm", label: "LiteLLM", provider: "litellm", defaultModel: "" },
			]),
		}),
	);
}