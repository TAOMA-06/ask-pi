import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { SlashCommandInfo, ToolInfo } from "@earendil-works/pi-coding-agent";
import { BUILTIN_COMMANDS } from "./builtins.ts";
import { type AskPiLocale, defaultAskPiLocale, localized } from "./i18n.ts";
import type {
	CapabilityDocEntry,
	CommandKind,
	ExtensionCommandEntry,
	InstalledPackageInfo,
	PromptTemplateEntry,
	RuntimeCapabilitySnapshot,
	SkillEntry,
	ToolCapabilityEntry,
} from "./types.ts";

const NOTES_DIR_NAME = "ask-pi";
const NOTES_FILE_NAME = "notes.md";
const SELF_COMMAND_NAME = "ask-pi";
const MAX_SHORTCUT_SCAN_BYTES = 50 * 1024;
const DOC_CANDIDATE_NAMES = ["llms.txt", "README_zh.md", "README.zh-CN.md", "README.md", "readme.md", "package.json"];

const STARTER_NOTES_EN = `# ask-pi personal quick-reference notes

> These notes are automatically supplied to \`/ask-pi\` as background context.
> Record your preferred shortcuts, workflows, and plugin usage reminders here.

## Examples (edit or remove as needed)
- \`alt+s\`: open the prompt snippet menu (\`/snippets\`)
- \`alt+a\`: open task sticky notes (\`/anchor\`)
- For repeated permission prompts or blocks, try \`/permission-mode\` and \`/security\`
`;

const STARTER_NOTES_ZH = `# ask-pi 个人速查笔记

> 这份笔记会自动提供给 \`/ask-pi\` 作为背景参考。
> 在这里记录你的常用快捷键、个人偏好流程、或者插件使用备忘。

## 示例（可按自己习惯修改或删掉）
- \`alt+s\`：打开提示片段开关菜单（\`/snippets\`）
- \`alt+a\`：打开任务便利贴（\`/anchor\`）
- 遇到权限频繁弹窗或被拦截时，优先问 \`/permission-mode\` 与 \`/security\`
`;

export interface CollectSnapshotInput {
	locale?: AskPiLocale;
	cwd: string;
	agentDir: string;
	commands: readonly SlashCommandInfo[];
	allTools: readonly ToolInfo[];
	activeTools: readonly string[];
	packageSpecs: ReadonlyArray<string | { source: string }>;
	modelLabel: string;
	thinkingLevel: string;
	contextUsageSummary: string;
}

export interface DocReadResult {
	ok: boolean;
	id: string;
	title?: string;
	content?: string;
	truncated?: boolean;
	error?: string;
}

export function getNotesFilePath(agentDir: string): string {
	return join(agentDir, NOTES_DIR_NAME, NOTES_FILE_NAME);
}

export function ensureNotesFile(
	agentDir: string,
	locale: AskPiLocale = defaultAskPiLocale(),
): { path: string; created: boolean; content: string } {
	const notesPath = getNotesFilePath(agentDir);
	const dir = dirname(notesPath);
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}
	if (!existsSync(notesPath)) {
		const starterNotes = locale === "zh" ? STARTER_NOTES_ZH : STARTER_NOTES_EN;
		writeFileSync(notesPath, starterNotes, "utf8");
		return { path: notesPath, created: true, content: starterNotes };
	}
	try {
		return { path: notesPath, created: false, content: readFileSync(notesPath, "utf8") };
	} catch {
		return { path: notesPath, created: false, content: "" };
	}
}

function safeRealpath(filePath: string): string {
	try {
		return realpathSync(filePath);
	} catch {
		return resolve(filePath);
	}
}

function isRegularFile(filePath: string): boolean {
	try {
		return statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function isDirectory(dirPath: string): boolean {
	try {
		return statSync(dirPath).isDirectory();
	} catch {
		return false;
	}
}

function expandHome(inputPath: string): string {
	if (inputPath === "~") return homedir();
	if (inputPath.startsWith("~/")) return join(homedir(), inputPath.slice(2));
	return inputPath;
}

function readJsonSafe(filePath: string): Record<string, unknown> | undefined {
	if (!isRegularFile(filePath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// Ignore malformed package.json
	}
	return undefined;
}

function parseNpmPackageName(specAfterPrefix: string): string {
	const trimmed = specAfterPrefix.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("@")) {
		const slashIdx = trimmed.indexOf("/");
		if (slashIdx > 0) {
			const verIdx = trimmed.indexOf("@", slashIdx + 1);
			return verIdx > 0 ? trimmed.slice(0, verIdx) : trimmed;
		}
		return trimmed;
	}
	const verIdx = trimmed.indexOf("@");
	return verIdx > 0 ? trimmed.slice(0, verIdx) : trimmed;
}

function resolvePackageRoot(source: string, agentDir: string, cwd: string): string | undefined {
	const trimmed = source.trim();
	if (!trimmed) return undefined;

	if (trimmed.startsWith("npm:")) {
		const pkgName = parseNpmPackageName(trimmed.slice(4));
		if (!pkgName) return undefined;
		const candidate = join(agentDir, "npm", "node_modules", pkgName);
		return isDirectory(candidate) ? candidate : undefined;
	}

	if (/^(https?:|git:|ssh:)/.test(trimmed)) {
		return undefined;
	}

	const expanded = expandHome(trimmed);
	const candidates = expanded.startsWith("/")
		? [expanded]
		: [resolve(agentDir, expanded), resolve(cwd, expanded)];

	for (const candidate of candidates) {
		if (isDirectory(candidate)) return candidate;
	}
	return undefined;
}

function findPackageRootFromPath(filePath: string | undefined, stopDirs: string[]): string | undefined {
	if (!filePath || filePath.startsWith("builtin:") || filePath.startsWith("<")) {
		return undefined;
	}
	const normalizedStops = new Set(stopDirs.map((d) => safeRealpath(d)));
	let current = isDirectory(filePath) ? safeRealpath(filePath) : safeRealpath(dirname(filePath));

	for (let depth = 0; depth < 4; depth++) {
		if (normalizedStops.has(current)) return undefined;
		if (isRegularFile(join(current, "package.json"))) {
			return current;
		}
		const parent = dirname(current);
		if (parent === current || normalizedStops.has(parent)) {
			// Directory directly inside extensions/ without a package.json is still its extension root
			return current;
		}
		current = parent;
	}
	return isDirectory(filePath) ? safeRealpath(filePath) : safeRealpath(dirname(filePath));
}

function extractShortcutsFromFile(filePath: string): string[] {
	try {
		const stats = statSync(filePath);
		if (!stats.isFile() || stats.size > MAX_SHORTCUT_SCAN_BYTES) return [];
		const content = readFileSync(filePath, "utf8");
		const found: string[] = [];
		const regex = /registerShortcut\(\s*["'`]([^"'`]+)["'`]/g;
		let match: RegExpExecArray | null;
		while ((match = regex.exec(content)) !== null) {
			if (!found.includes(match[1])) {
				found.push(match[1]);
			}
		}
		return found;
	} catch {
		return [];
	}
}

function scanPackageShortcuts(rootDir: string, pkgJson?: Record<string, unknown>): string[] {
	const candidates: string[] = [];
	const piField = pkgJson?.pi;
	if (piField && typeof piField === "object" && !Array.isArray(piField)) {
		const exts = (piField as Record<string, unknown>).extensions;
		if (Array.isArray(exts)) {
			for (const rel of exts) {
				if (typeof rel === "string") candidates.push(resolve(rootDir, rel));
			}
		}
	}
	for (const fallback of ["index.ts", "index.js", join("extensions", "index.ts"), join("src", "extension.ts")]) {
		candidates.push(resolve(rootDir, fallback));
	}

	const shortcuts: string[] = [];
	const seen = new Set<string>();
	for (const file of candidates) {
		const real = safeRealpath(file);
		if (seen.has(real)) continue;
		seen.add(real);
		for (const sc of extractShortcutsFromFile(file)) {
			if (!shortcuts.includes(sc)) shortcuts.push(sc);
		}
	}
	return shortcuts;
}

interface DocRegistry {
	docsById: Map<string, CapabilityDocEntry>;
	pathToId: Map<string, string>;
	register: (
		proposedId: string,
		title: string,
		kind: CapabilityDocEntry["kind"],
		filePath: string,
	) => string | undefined;
}

function createDocRegistry(): DocRegistry {
	const docsById = new Map<string, CapabilityDocEntry>();
	const pathToId = new Map<string, string>();

	const register = (
		proposedId: string,
		title: string,
		kind: CapabilityDocEntry["kind"],
		filePath: string,
	): string | undefined => {
		if (!isRegularFile(filePath)) return undefined;
		const real = safeRealpath(filePath);
		const existing = pathToId.get(real);
		if (existing) return existing;

		let finalId = proposedId;
		let counter = 2;
		while (docsById.has(finalId)) {
			finalId = `${proposedId}#${counter}`;
			counter++;
		}

		docsById.set(finalId, { id: finalId, title, kind, filePath: real });
		pathToId.set(real, finalId);
		return finalId;
	};

	return { docsById, pathToId, register };
}

function registerPackageDocs(
	registry: DocRegistry,
	prefix: string,
	rootDir: string,
): { docIds: string[]; description?: string; pkgJson?: Record<string, unknown> } {
	const docIds: string[] = [];
	const pkgJson = readJsonSafe(join(rootDir, "package.json"));
	const description = typeof pkgJson?.description === "string" ? pkgJson.description.trim() : undefined;

	for (const fileName of DOC_CANDIDATE_NAMES) {
		const candidate = join(rootDir, fileName);
		const docKind = prefix.startsWith("pkg:") ? "package" : "extension";
		const id = registry.register(`${prefix}/${fileName}`, `${basename(rootDir)}/${fileName}`, docKind, candidate);
		if (id && !docIds.includes(id)) {
			docIds.push(id);
		}
	}

	const skillsSubdir = join(rootDir, "skills");
	if (isDirectory(skillsSubdir)) {
		try {
			for (const entry of readdirSync(skillsSubdir, { withFileTypes: true })) {
				if (!entry.isDirectory()) continue;
				const skillFile = join(skillsSubdir, entry.name, "SKILL.md");
				const id = registry.register(
					`${prefix}/skill:${entry.name}`,
					`${basename(rootDir)}/skills/${entry.name}/SKILL.md`,
					"skill",
					skillFile,
				);
				if (id && !docIds.includes(id)) {
					docIds.push(id);
				}
			}
		} catch {
			// Ignore unreadable skills dir
		}
	}

	return { docIds, description, pkgJson };
}

export function collectCapabilitySnapshot(input: CollectSnapshotInput): RuntimeCapabilitySnapshot {
	const locale = input.locale ?? defaultAskPiLocale();
	const registry = createDocRegistry();
	const notes = ensureNotesFile(input.agentDir, locale);
	if (notes.content.trim().length > 0) {
		registry.register(
			"notes",
			localized(locale, "Personal quick-reference notes (notes.md)", "个人速查笔记 (notes.md)"),
			"notes",
			notes.path,
		);
	}

	const stopDirs = [
		join(input.agentDir, "extensions"),
		join(input.agentDir, "npm", "node_modules"),
		join(input.cwd, ".pi", "extensions"),
	];

	const packagesByRoot = new Map<string, InstalledPackageInfo>();

	const ensurePackageRecord = (
		name: string,
		source: string,
		rootDir: string,
		prefix: string,
	): InstalledPackageInfo => {
		const realRoot = safeRealpath(rootDir);
		const existing = packagesByRoot.get(realRoot);
		if (existing) return existing;

		const { docIds, description, pkgJson } = registerPackageDocs(registry, prefix, realRoot);
		const shortcuts = scanPackageShortcuts(realRoot, pkgJson);
		const info: InstalledPackageInfo = {
			name: typeof pkgJson?.name === "string" && pkgJson.name.trim() ? pkgJson.name.trim() : name,
			source,
			rootDir: realRoot,
			description,
			docIds,
			commands: [],
			shortcuts,
		};
		packagesByRoot.set(realRoot, info);
		return info;
	};

	// 1. Scan configured packages in settings.json
	for (const rawSpec of input.packageSpecs) {
		const source = typeof rawSpec === "string" ? rawSpec : rawSpec?.source;
		if (!source) continue;
		const rootDir = resolvePackageRoot(source, input.agentDir, input.cwd);
		if (!rootDir) continue;
		const fallbackName = basename(rootDir);
		const pkgJson = readJsonSafe(join(rootDir, "package.json"));
		const pkgName = typeof pkgJson?.name === "string" && pkgJson.name.trim() ? pkgJson.name.trim() : fallbackName;
		if (pkgName === SELF_COMMAND_NAME) continue;
		ensurePackageRecord(pkgName, source, rootDir, `pkg:${pkgName}`);
	}

	// 2. Scan local extension directories (~/.pi/agent/extensions & <cwd>/.pi/extensions)
	const localExtDirs = [
		{ dir: join(input.agentDir, "extensions"), scope: "user" },
		{ dir: join(input.cwd, ".pi", "extensions"), scope: "project" },
	];
	for (const { dir, scope } of localExtDirs) {
		if (!isDirectory(dir)) continue;
		try {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name.endsWith(".disabled")) {
					continue;
				}
				if (entry.name === SELF_COMMAND_NAME) continue;
				const fullPath = join(dir, entry.name);
				if (entry.isDirectory()) {
					ensurePackageRecord(entry.name, `${scope}:${entry.name}`, fullPath, `ext:${entry.name}`);
				} else if (entry.isFile() && /\.(ts|js|mts|mjs)$/i.test(entry.name)) {
					const shortcuts = extractShortcutsFromFile(fullPath);
					const baseName = entry.name.replace(/\.(ts|js|mts|mjs)$/i, "");
					if (shortcuts.length > 0 && !packagesByRoot.has(safeRealpath(fullPath))) {
						packagesByRoot.set(safeRealpath(fullPath), {
							name: baseName,
							source: `${scope}:${entry.name}`,
							rootDir: dir,
							docIds: [],
							commands: [],
							shortcuts,
						});
					}
				}
			}
		} catch {
			// Ignore unreadable extension directory
		}
	}

	// 3. Collect commands, skills, and prompt templates from pi.getCommands()
	const extensionCommands: ExtensionCommandEntry[] = [];
	const promptTemplates: PromptTemplateEntry[] = [];
	const skills: SkillEntry[] = [];
	const validCommandNames = new Set<string>();
	const commandKinds = new Map<string, CommandKind>();

	for (const builtin of BUILTIN_COMMANDS) {
		validCommandNames.add(builtin.name);
		commandKinds.set(builtin.name, "builtin");
	}

	for (const cmd of input.commands) {
		if (cmd.name === SELF_COMMAND_NAME) continue;

		if (cmd.source === "extension") {
			const sourcePath = cmd.sourceInfo?.path;
			const rootDir = findPackageRootFromPath(sourcePath, stopDirs);
			let docIds: string[] = [];
			if (rootDir) {
				const pkgInfo = packagesByRoot.get(safeRealpath(rootDir)) ??
					ensurePackageRecord(basename(rootDir), cmd.sourceInfo?.source || "extension", rootDir, `ext:${basename(rootDir)}`);
				if (!pkgInfo.commands.includes(cmd.name)) {
					pkgInfo.commands.push(cmd.name);
				}
				docIds = pkgInfo.docIds;
			}
			extensionCommands.push({
				name: cmd.name,
				description: (cmd.description || "").trim(),
				sourcePath,
				docIds,
			});
			validCommandNames.add(cmd.name);
			commandKinds.set(cmd.name, "extension");
		} else if (cmd.source === "prompt") {
			promptTemplates.push({
				name: cmd.name,
				description: (cmd.description || "").trim(),
				sourcePath: cmd.sourceInfo?.path,
			});
			validCommandNames.add(cmd.name);
			commandKinds.set(cmd.name, "prompt");
		} else if (cmd.source === "skill") {
			const filePath = cmd.sourceInfo?.path;
			const shortName = cmd.name.startsWith("skill:") ? cmd.name.slice("skill:".length) : cmd.name;
			const docIds: string[] = [];
			if (filePath && isRegularFile(filePath)) {
				const mainDocId = registry.register(`skill:${shortName}`, `${shortName}/SKILL.md`, "skill", filePath);
				if (mainDocId) docIds.push(mainDocId);

				const skillDir = dirname(filePath);
				if (basename(filePath).toUpperCase() === "SKILL.MD" && isDirectory(skillDir)) {
					try {
						for (const sibling of readdirSync(skillDir, { withFileTypes: true })) {
							if (!sibling.isFile()) continue;
							if (!sibling.name.toLowerCase().endsWith(".md")) continue;
							if (sibling.name.toUpperCase() === "SKILL.MD") continue;
							const sibId = registry.register(
								`skill:${shortName}/${sibling.name}`,
								`${shortName}/${sibling.name}`,
								"skill",
								join(skillDir, sibling.name),
							);
							if (sibId) docIds.push(sibId);
						}
					} catch {
						// Ignore unreadable sibling docs
					}
				}
			}

			skills.push({
				name: shortName,
				commandName: cmd.name,
				description: (cmd.description || "").trim(),
				filePath,
				docIds,
			});
			validCommandNames.add(cmd.name);
			commandKinds.set(cmd.name, "skill");
		}
	}

	// 4. Collect tools
	const activeSet = new Set(input.activeTools);
	const tools: ToolCapabilityEntry[] = input.allTools.map((tool) => ({
		name: tool.name,
		description: (tool.description || "").split("\n")[0].trim(),
		active: activeSet.has(tool.name),
		sourcePath: tool.sourceInfo?.path,
	}));

	return {
		locale,
		cwd: input.cwd,
		agentDir: input.agentDir,
		notesPath: notes.path,
		notesContent: notes.content,
		modelLabel: input.modelLabel,
		thinkingLevel: input.thinkingLevel,
		contextUsageSummary: input.contextUsageSummary,
		builtins: BUILTIN_COMMANDS,
		extensionCommands,
		promptTemplates,
		skills,
		tools,
		packages: Array.from(packagesByRoot.values()),
		docsById: registry.docsById,
		validCommandNames,
		commandKinds,
	};
}

export function readAllowlistedDoc(
	snapshot: RuntimeCapabilitySnapshot,
	docId: string,
	maxChars = 12000,
): DocReadResult {
	const entry = snapshot.docsById.get(docId);
	if (!entry) {
		return {
			ok: false,
			id: docId,
			error: localized(
				snapshot.locale,
				`Unregistered document ID "${docId}". Only doc_ids listed in the catalog can be read.`,
				`未登记的文档 ID "${docId}"。只能读取目录中列出的 doc_id。`,
			),
		};
	}

	try {
		let content: string;
		if (basename(entry.filePath) === "package.json") {
			const pkg = readJsonSafe(entry.filePath);
			content = pkg
				? JSON.stringify(
					{
						name: pkg.name,
						version: pkg.version,
						description: pkg.description,
						keywords: pkg.keywords,
						pi: pkg.pi,
					},
					null,
					2,
				)
				: readFileSync(entry.filePath, "utf8");
		} else {
			content = readFileSync(entry.filePath, "utf8");
		}

		if (content.length > maxChars) {
			return {
				ok: true,
				id: entry.id,
				title: entry.title,
				content: `${content.slice(0, maxChars)}\n\n${localized(
					snapshot.locale,
					`[Truncated; original length ${content.length} characters]`,
					`[已截断，原长 ${content.length} 字符]`,
				)}`,
				truncated: true,
			};
		}

		return {
			ok: true,
			id: entry.id,
			title: entry.title,
			content,
			truncated: false,
		};
	} catch (err) {
		return {
			ok: false,
			id: docId,
			error: localized(
				snapshot.locale,
				`Failed to read document: ${err instanceof Error ? err.message : String(err)}`,
				`读取文档失败: ${err instanceof Error ? err.message : String(err)}`,
			),
		};
	}
}

export function formatCatalogForPrompt(snapshot: RuntimeCapabilitySnapshot): string {
	const sections: string[] = [];
	const locale = snapshot.locale;

	sections.push([
		localized(locale, "## Current environment", "## 当前环境状态"),
		`${localized(locale, "- Working directory (cwd):", "- 工作目录 (cwd):")} ${snapshot.cwd}`,
		`${localized(locale, "- Current model:", "- 当前模型:")} ${snapshot.modelLabel}`,
		`${localized(locale, "- Thinking level:", "- Thinking 级别:")} ${snapshot.thinkingLevel}`,
		`${localized(locale, "- Context usage:", "- 上下文用量:")} ${snapshot.contextUsageSummary}`,
	].join("\n"));

	if (snapshot.notesContent.trim()) {
		const notesCap = 3500;
		const notesBody = snapshot.notesContent.trim().length > notesCap
			? `${snapshot.notesContent.trim().slice(0, notesCap)}\n...${localized(
				locale,
				"[notes.md truncated; use doc_id: notes to read more]",
				"[notes.md 已截断，可用 doc_id: notes 查看]",
			)}`
			: snapshot.notesContent.trim();
		sections.push(`${localized(locale, "## User quick-reference notes", "## 用户个人速查笔记")} (${snapshot.notesPath})\n${notesBody}`);
	}

	const builtinLines = snapshot.builtins.map((b) => {
		const hint = b.argumentHint ? ` ${b.argumentHint}` : "";
		return `- \`/${b.name}${hint}\` [${b.category}]: ${b.description}`;
	});
	sections.push(`${localized(locale, "## Pi built-in slash commands", "## Pi 内置斜杠命令")} (${snapshot.builtins.length})\n${builtinLines.join("\n")}`);

	if (snapshot.extensionCommands.length > 0) {
		const extLines = snapshot.extensionCommands.map((cmd) => {
			const docs = cmd.docIds.length > 0 ? ` (docs: ${cmd.docIds.slice(0, 3).join(", ")})` : "";
			const desc = cmd.description || localized(locale, "No description", "无描述");
			return `- \`/${cmd.name}\`: ${desc}${docs}`;
		});
		sections.push(`${localized(locale, "## Installed extension commands", "## 已安装插件斜杠命令")} (${snapshot.extensionCommands.length})\n${extLines.join("\n")}`);
	}

	if (snapshot.promptTemplates.length > 0) {
		const promptLines = snapshot.promptTemplates.map(
			(p) => `- \`/${p.name}\`: ${p.description || localized(locale, "Prompt template", "Prompt 模板")}`,
		);
		sections.push(`${localized(locale, "## Prompt templates", "## Prompt 模板")} (${snapshot.promptTemplates.length})\n${promptLines.join("\n")}`);
	}

	if (snapshot.skills.length > 0) {
		const skillLines = snapshot.skills.map((s) => {
			const docs = s.docIds.length > 0 ? ` (docs: ${s.docIds.join(", ")})` : "";
			return `- \`/${s.commandName}\`: ${s.description || localized(locale, "No description", "无描述")}${docs}`;
		});
		sections.push(`${localized(locale, "## Loaded skills", "## 已加载 Skills")} (${snapshot.skills.length})\n${skillLines.join("\n")}`);
	}

	if (snapshot.packages.length > 0) {
		const pkgLines = snapshot.packages.map((p) => {
			const cmds = p.commands.length > 0
				? ` | ${localized(locale, "Commands:", "命令:")} ${p.commands.map((c) => `/${c}`).join(", ")}`
				: ` | ${localized(locale, "No standalone slash command", "无独立斜杠命令")}`;
			const shortcuts = p.shortcuts.length > 0
				? ` | ${localized(locale, "Shortcuts:", "快捷键:")} ${p.shortcuts.join(", ")}`
				: "";
			const docs = p.docIds.length > 0 ? ` | docs: ${p.docIds.slice(0, 4).join(", ")}` : "";
			const desc = p.description ? ` — ${p.description}` : "";
			return `- **${p.name}**${desc}${cmds}${shortcuts}${docs}`;
		});
		sections.push(`${localized(locale, "## Installed packages / passive enhancements", "## 已安装扩展包 / 被动增强插件")} (${snapshot.packages.length})\n${pkgLines.join("\n")}`);
	}

	if (snapshot.tools.length > 0) {
		const activeNames = snapshot.tools.filter((t) => t.active).map((t) => t.name);
		const inactiveNames = snapshot.tools.filter((t) => !t.active).map((t) => t.name);
		const toolLines = [
			`${localized(locale, "- Active tools", "- 当前活跃工具")} (${activeNames.length}): ${activeNames.join(", ") || localized(locale, "none", "无")}`,
		];
		if (inactiveNames.length > 0) {
			toolLines.push(`${localized(locale, "- Other registered/lazy tools", "- 其它已注册/延迟工具")} (${inactiveNames.length}): ${inactiveNames.join(", ")}`);
		}
		sections.push(`${localized(locale, "## Available tools", "## 当前可用工具")}\n${toolLines.join("\n")}`);
	}

	return sections.join("\n\n");
}
