import type { BuiltinCommandEntry } from "./types.ts";

/**
 * Pi 1.6.1 built-in slash commands (kept explicit because pi-coding-agent
 * does not export BUILTIN_SLASH_COMMANDS from its public root entrypoint).
 */
export const BUILTIN_COMMANDS: readonly BuiltinCommandEntry[] = [
	{
		name: "settings",
		description: "Open the settings menu",
		category: "Configuration & modes",
	},
	{
		name: "model",
		description: "Switch the model used by the current conversation",
		argumentHint: "<provider/model>",
		category: "Configuration & modes",
	},
	{
		name: "thinking",
		description: "Set thinking depth (off/minimal/low/medium/high/xhigh)",
		argumentHint: "<level>",
		category: "Configuration & modes",
	},
	{
		name: "scoped-models",
		description: "Configure the model scope cycled with Ctrl+P",
		category: "Configuration & modes",
	},
	{
		name: "trust",
		description: "Manage trust for the current project (affects project extension/config loading)",
		category: "Security & environment",
	},
	{
		name: "login",
		description: "Sign in or configure authentication for a model provider",
		argumentHint: "<provider>",
		category: "Security & environment",
	},
	{
		name: "logout",
		description: "Remove model provider authentication",
		category: "Security & environment",
	},
	{
		name: "reload",
		description: "Reload extensions, skills, prompt templates, themes, and keybindings",
		category: "Security & environment",
	},
	{
		name: "compact",
		description: "Compact the current conversation context, optionally with a focus prompt",
		category: "Conversation & context",
	},
	{
		name: "new",
		description: "Clear the current context and start a new conversation",
		category: "Conversation & context",
	},
	{
		name: "fork",
		description: "Fork a new conversation from an earlier message",
		category: "Conversation & context",
	},
	{
		name: "clone",
		description: "Clone the complete conversation at the current position",
		category: "Conversation & context",
	},
	{
		name: "tree",
		description: "Browse the conversation tree and switch branches",
		category: "Conversation & context",
	},
	{
		name: "resume",
		description: "Resume a previous conversation",
		category: "Conversation & context",
	},
	{
		name: "name",
		description: "Set a display name for the current conversation",
		category: "Conversation & context",
	},
	{
		name: "session",
		description: "View conversation statistics and context usage",
		category: "Conversation & context",
	},
	{
		name: "export",
		description: "Export the conversation (HTML by default, or an .html/.jsonl path)",
		category: "Export & sharing",
	},
	{
		name: "import",
		description: "Import a JSONL conversation file",
		category: "Export & sharing",
	},
	{
		name: "share",
		description: "Share the conversation through Radius or a GitHub Gist",
		category: "Export & sharing",
	},
	{
		name: "copy",
		description: "Copy the previous assistant response to the clipboard",
		category: "Export & sharing",
	},
	{
		name: "hotkeys",
		description: "List all current Pi keyboard shortcuts",
		category: "Help & diagnostics",
	},
	{
		name: "changelog",
		description: "View the Pi changelog",
		category: "Help & diagnostics",
	},
	{
		name: "bug",
		description: "Report a problem to the Pi developers",
		argumentHint: "<description>",
		category: "Help & diagnostics",
	},
	{
		name: "quit",
		description: "Quit Pi",
		category: "Help & diagnostics",
	},
];
