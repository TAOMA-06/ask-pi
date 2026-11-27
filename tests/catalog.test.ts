import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BUILTIN_COMMANDS } from "../src/builtins.ts";
import {
	collectCapabilitySnapshot,
	ensureNotesFile,
	formatCatalogForPrompt,
	getNotesFilePath,
	readAllowlistedDoc,
} from "../src/catalog.ts";

function fakeSource(path: string, source = "user") {
	return { path, source, scope: "user" as const, origin: "package" as const };
}

test("BUILTIN_COMMANDS covers essential Pi built-ins", () => {
	const names = new Set(BUILTIN_COMMANDS.map((c) => c.name));
	for (const required of ["compact", "model", "thinking", "tree", "fork", "hotkeys", "reload", "trust"]) {
		assert.ok(names.has(required), `missing builtin /${required}`);
	}
	assert.equal(BUILTIN_COMMANDS.length, 24);
});

test("ensureNotesFile creates starter template once and preserves edits", () => {
	const root = mkdtempSync(join(tmpdir(), "ask-pi-notes-"));
	try {
		const first = ensureNotesFile(root, "zh");
		assert.equal(first.created, true);
		assert.equal(first.path, getNotesFilePath(root));
		assert.ok(existsSync(first.path));
		assert.match(first.content, /个人速查笔记/);

		writeFileSync(first.path, "# My Custom Shortcuts\n- alt+x: custom\n", "utf8");
		const second = ensureNotesFile(root);
		assert.equal(second.created, false);
		assert.match(second.content, /My Custom Shortcuts/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("collectCapabilitySnapshot discovers skills, sibling docs, packages, shortcuts, and enforces allowlisted doc reads", () => {
	const root = mkdtempSync(join(tmpdir(), "ask-pi-snap-"));
	try {
		const agentDir = join(root, "agent");
		const cwd = join(root, "repo");
		const pkgDir = join(agentDir, "npm", "node_modules", "sample-security");
		const passivePkgDir = join(agentDir, "npm", "node_modules", "@acme", "lsp-helper");
		const skillDir = join(cwd, ".agents", "skills", "ask-matt");
		const extDir = join(agentDir, "extensions", "my-snippets");

		mkdirSync(pkgDir, { recursive: true });
		mkdirSync(passivePkgDir, { recursive: true });
		mkdirSync(skillDir, { recursive: true });
		mkdirSync(extDir, { recursive: true });

		writeFileSync(
			join(pkgDir, "package.json"),
			JSON.stringify({ name: "sample-security", version: "1.0.0", description: "Security modes", secretInternal: "ignore-me" }),
			"utf8",
		);
		writeFileSync(join(pkgDir, "llms.txt"), "Modes: default, advanced-secure, YOLO\n", "utf8");
		writeFileSync(join(pkgDir, "index.ts"), "// command entry\n", "utf8");

		writeFileSync(
			join(passivePkgDir, "package.json"),
			JSON.stringify({ name: "@acme/lsp-helper", version: "0.2.0", description: "Passive LSP diagnostics" }),
			"utf8",
		);
		writeFileSync(join(passivePkgDir, "README.md"), "# LSP Helper\nRuns automatically on edit.\n", "utf8");

		writeFileSync(join(skillDir, "SKILL.md"), "---\nname: ask-matt\ndescription: Router\n---\n# Ask Matt\n", "utf8");
		writeFileSync(join(skillDir, "PHASE-BOUNDARIES.md"), "# Phase boundaries\nContinue vs /compact\n", "utf8");

		writeFileSync(join(extDir, "index.ts"), 'pi.registerShortcut("alt+s", { description: "snippets" });\n', "utf8");
		writeFileSync(join(extDir, "README.md"), "# Snippets\nPress alt+s\n", "utf8");

		// Secret file outside allowlist
		const secretFile = join(root, "secret.txt");
		writeFileSync(secretFile, "TOP_SECRET_TOKEN=12345", "utf8");

		const snapshot = collectCapabilitySnapshot({
			locale: "zh",
			cwd,
			agentDir,
			commands: [
				{
					name: "ask-pi",
					description: "should be excluded as self",
					source: "extension",
					sourceInfo: fakeSource(join(extDir, "ask-pi.ts")),
				},
				{
					name: "permission-mode",
					description: "Switch security mode",
					source: "extension",
					sourceInfo: fakeSource(join(pkgDir, "index.ts")),
				},
				{
					name: "skill:ask-matt",
					description: "Ask which skill fits",
					source: "skill",
					sourceInfo: fakeSource(join(skillDir, "SKILL.md")),
				},
				{
					name: "daily-review",
					description: "Prompt template for review",
					source: "prompt",
					sourceInfo: fakeSource(join(cwd, "prompts", "daily-review.md")),
				},
			],
			allTools: [
				{
					name: "read",
					description: "Read file",
					parameters: {},
					exposure: "direct",
					sourceInfo: fakeSource("builtin:read"),
				},
			] as never,
			activeTools: ["read"],
			packageSpecs: ["npm:sample-security@1.0.0", "npm:@acme/lsp-helper@^0.2.0"],
			modelLabel: "github-copilot/mai-code-2",
			thinkingLevel: "medium",
			contextUsageSummary: "12.3% (15,000 / 128,000 tokens)",
		});

		assert.ok(!snapshot.validCommandNames.has("ask-pi"));
		assert.ok(snapshot.validCommandNames.has("permission-mode"));
		assert.ok(snapshot.validCommandNames.has("skill:ask-matt"));
		assert.ok(snapshot.validCommandNames.has("daily-review"));
		assert.ok(snapshot.validCommandNames.has("compact"));

		// Sibling markdown inside skill directory is registered
		assert.ok(snapshot.docsById.has("skill:ask-matt"));
		assert.ok(snapshot.docsById.has("skill:ask-matt/PHASE-BOUNDARIES.md"));

		// Scoped npm package with version suffix resolved properly
		const lspPkg = snapshot.packages.find((p) => p.name === "@acme/lsp-helper");
		assert.ok(lspPkg, "expected scoped package @acme/lsp-helper");
		assert.ok(lspPkg.docIds.some((id) => id.endsWith("/README.md")));

		// Shortcut scan on local extension
		const snippetPkg = snapshot.packages.find((p) => p.name === "my-snippets");
		assert.ok(snippetPkg);
		assert.deepEqual(snippetPkg.shortcuts, ["alt+s"]);

		// Allowlisted doc read succeeds and package.json filters arbitrary keys
		const llmsDoc = readAllowlistedDoc(snapshot, "pkg:sample-security/llms.txt");
		assert.equal(llmsDoc.ok, true);
		assert.match(llmsDoc.content ?? "", /advanced-secure/);

		const pkgDoc = readAllowlistedDoc(snapshot, "pkg:sample-security/package.json");
		assert.equal(pkgDoc.ok, true);
		assert.doesNotMatch(pkgDoc.content ?? "", /secretInternal/);

		// Non-allowlisted / path traversal attempts fail closed
		assert.equal(readAllowlistedDoc(snapshot, secretFile).ok, false);
		assert.equal(readAllowlistedDoc(snapshot, "../secret.txt").ok, false);
		assert.equal(readAllowlistedDoc(snapshot, "~/.ssh/id_rsa").ok, false);

		// Truncation works cleanly
		const longFile = join(pkgDir, "README.md");
		writeFileSync(longFile, "A".repeat(200), "utf8");
		const bigSnap = collectCapabilitySnapshot({
			locale: "zh",
			cwd,
			agentDir,
			commands: [],
			allTools: [],
			activeTools: [],
			packageSpecs: ["npm:sample-security"],
			modelLabel: "m",
			thinkingLevel: "off",
			contextUsageSummary: "0%",
		});
		const truncated = readAllowlistedDoc(bigSnap, "pkg:sample-security/README.md", 50);
		assert.equal(truncated.ok, true);
		assert.equal(truncated.truncated, true);
		assert.match(truncated.content ?? "", /已截断/);

		// Prompt formatting includes key sections
		const promptText = formatCatalogForPrompt(snapshot);
		assert.match(promptText, /\/permission-mode/);
		assert.match(promptText, /\/skill:ask-matt/);
		assert.match(promptText, /@acme\/lsp-helper/);
		assert.match(promptText, /alt\+s/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("real ~/.pi/agent environment discovers auto-permission-system docs when installed", (t) => {
	const realAgentDir = join(homedir(), ".pi", "agent");
	const apsDir = join(realAgentDir, "npm", "node_modules", "auto-permission-system");
	if (!existsSync(apsDir)) {
		t.skip("auto-permission-system not installed in ~/.pi/agent");
		return;
	}
	const tmpNotesParent = mkdtempSync(join(tmpdir(), "ask-pi-real-test-"));
	try {
		// Read real settings packages without modifying user's ~/.pi/agent/ask-pi
		const settingsRaw = readFileSync(join(realAgentDir, "settings.json"), "utf8");
		const settings = JSON.parse(settingsRaw) as { packages?: Array<string | { source: string }> };
		const snapshot = collectCapabilitySnapshot({
			locale: "zh",
			cwd: "/Users/taoma/Documents/Friday-home",
			agentDir: realAgentDir,
			commands: [
				{
					name: "permission-mode",
					description: "Switch permission mode",
					source: "extension",
					sourceInfo: fakeSource(join(apsDir, "extensions", "permission-mode.ts")),
				},
			],
			allTools: [],
			activeTools: [],
			packageSpecs: settings.packages ?? [],
			modelLabel: "github-copilot/mai-code-2",
			thinkingLevel: "medium",
			contextUsageSummary: "10%",
		});
		const doc = readAllowlistedDoc(snapshot, "pkg:auto-permission-system/llms.txt");
		assert.equal(doc.ok, true);
		assert.match(doc.content ?? "", /advanced-secure/);
		assert.match(doc.content ?? "", /\/permission-mode/);
	} finally {
		rmSync(tmpNotesParent, { recursive: true, force: true });
	}
});
