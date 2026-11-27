import type { AskPiLocale } from "./i18n.ts";

export type CommandKind = "builtin" | "extension" | "skill" | "prompt";

export interface BuiltinCommandEntry {
	name: string;
	description: string;
	argumentHint?: string;
	category: string;
}

export interface CapabilityDocEntry {
	id: string;
	title: string;
	kind: "skill" | "extension" | "package" | "notes";
	filePath: string;
}

export interface ExtensionCommandEntry {
	name: string;
	description: string;
	sourcePath?: string;
	docIds: string[];
}

export interface PromptTemplateEntry {
	name: string;
	description: string;
	sourcePath?: string;
}

export interface SkillEntry {
	name: string;
	commandName: string;
	description: string;
	filePath?: string;
	docIds: string[];
}

export interface ToolCapabilityEntry {
	name: string;
	description: string;
	active: boolean;
	sourcePath?: string;
}

export interface InstalledPackageInfo {
	name: string;
	source: string;
	rootDir: string;
	description?: string;
	docIds: string[];
	commands: string[];
	shortcuts: string[];
}

export interface RuntimeCapabilitySnapshot {
	locale: AskPiLocale;
	cwd: string;
	agentDir: string;
	notesPath: string;
	notesContent: string;
	modelLabel: string;
	thinkingLevel: string;
	contextUsageSummary: string;
	builtins: readonly BuiltinCommandEntry[];
	extensionCommands: ExtensionCommandEntry[];
	promptTemplates: PromptTemplateEntry[];
	skills: SkillEntry[];
	tools: ToolCapabilityEntry[];
	packages: InstalledPackageInfo[];
	docsById: Map<string, CapabilityDocEntry>;
	validCommandNames: Set<string>;
	commandKinds: Map<string, CommandKind>;
}

export interface RecommendedAction {
	command: string;
	label?: string;
	kind: CommandKind;
}

export interface AskPiTurn {
	question: string;
	answer: string;
	actions: RecommendedAction[];
	docsRead: string[];
	aborted?: boolean;
	error?: string;
}

export interface AskPiSavedCardData {
	locale?: AskPiLocale;
	question: string;
	answer: string;
	commands: string[];
	modelLabel: string;
	timestamp: number;
}

export type AskPiOverlayResult =
	| { action: "close" }
	| { action: "fill"; command: string };
