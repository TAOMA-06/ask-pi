import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { type ModelStreamRegistry, runAdvisorTurn } from "../src/advisor.ts";
import { collectCapabilitySnapshot, ensureNotesFile } from "../src/catalog.ts";
import { type AskPiLocale, defaultAskPiLocale, detectAskPiLocale, localized } from "../src/i18n.ts";
import type { AskPiSavedCardData, AskPiTurn } from "../src/types.ts";
import { openAskPiOverlay, renderSavedCard } from "../src/ui.ts";

const SAVED_CARD_ENTRY_TYPE = "ask-pi-card";

function formatContextUsage(ctx: ExtensionCommandContext, locale: AskPiLocale): string {
	const usage = ctx.getContextUsage();
	if (!usage) return localized(locale, "unknown", "未知");
	const unknown = localized(locale, "unknown", "未知");
	const pct = usage.percent !== null ? `${usage.percent.toFixed(1)}%` : unknown;
	const tokens = usage.tokens !== null ? `${usage.tokens.toLocaleString()}` : unknown;
	return `${pct} (${tokens} / ${usage.contextWindow.toLocaleString()} tokens)`;
}

function saveTurnAsCard(
	pi: ExtensionAPI,
	modelLabel: string,
	turn: AskPiTurn,
	locale: AskPiLocale,
): void {
	const payload: AskPiSavedCardData = {
		locale,
		question: turn.question,
		answer: turn.answer,
		commands: turn.actions.map((a) => a.command),
		modelLabel,
		timestamp: Date.now(),
	};
	pi.appendEntry<AskPiSavedCardData>(SAVED_CARD_ENTRY_TYPE, payload);
}

export default function askPiExtension(pi: ExtensionAPI): void {
	pi.registerEntryRenderer<AskPiSavedCardData>(SAVED_CARD_ENTRY_TYPE, renderSavedCard);

	pi.registerCommand("ask-pi", {
		description: "Ask which Pi commands, extensions, or skills fit your situation (isolated side channel)",
		getArgumentCompletions: (prefix: string) => {
			const trimmed = prefix.trim().toLowerCase();
			if ("notes".startsWith(trimmed)) {
				return [{ value: "notes", label: "notes", description: "View or create the personal quick-reference notes path" }];
			}
			return null;
		},
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const trimmed = args.trim();
			const agentDir = getAgentDir();
			const locale = detectAskPiLocale(trimmed, defaultAskPiLocale());

			if (trimmed === "notes") {
				const notes = ensureNotesFile(agentDir, locale);
				const verb = localized(
					locale,
					notes.created ? "Created the personal quick-reference template" : "Personal quick-reference notes path",
					notes.created ? "已创建个人速查笔记模板" : "个人速查笔记路径",
				);
				ctx.ui.notify(`${verb}: ${notes.path}`, "info");
				return;
			}

			if (!ctx.model) {
				ctx.ui.notify(localized(
					locale,
					"No model is selected for this session. Run /model before using /ask-pi.",
					"当前会话尚未选择模型，请先运行 /model 选择模型后再使用 /ask-pi",
				), "warning");
				return;
			}

			const settings = pi.getSettings();
			const modelLabel = `${ctx.model.provider}/${ctx.model.id}`;
			const snapshot = collectCapabilitySnapshot({
				locale,
				cwd: ctx.cwd,
				agentDir,
				commands: pi.getCommands(),
				allTools: pi.getAllTools(),
				activeTools: pi.getActiveTools(),
				packageSpecs: settings.packages ?? [],
				modelLabel,
				thinkingLevel: pi.getThinkingLevel(),
				contextUsageSummary: formatContextUsage(ctx, locale),
			});

			if (ctx.mode !== "tui" || !ctx.hasUI) {
				if (!trimmed) {
					ctx.ui.notify(localized(
						locale,
						"Usage: /ask-pi <your question or situation>, for example /ask-pi How can I change permission mode?",
						"用法：/ask-pi <你的问题或处境>，例如 /ask-pi 现在被权限拦截怎么调整审查模式",
					), "warning");
					return;
				}
				const output = await runAdvisorTurn({
					model: ctx.model,
					modelRegistry: ctx.modelRegistry as unknown as ModelStreamRegistry,
					snapshot,
					history: [],
					question: trimmed,
					locale,
				});
				if (output.turn.error) {
					ctx.ui.notify(localized(locale, `ask-pi failed: ${output.turn.error}`, `ask-pi 失败：${output.turn.error}`), "error");
					return;
				}
				saveTurnAsCard(pi, modelLabel, output.turn, locale);
				ctx.ui.notify(output.turn.answer, "info");
				return;
			}

			const result = await openAskPiOverlay({
				ctx,
				model: ctx.model,
				snapshot,
				initialQuestion: trimmed || undefined,
				locale,
				onSaveCard: (turn) => saveTurnAsCard(
					pi,
					modelLabel,
					turn,
					detectAskPiLocale(turn.question, locale),
				),
			});

			if (result.action === "fill") {
				ctx.ui.setEditorText(result.command);
				ctx.ui.notify(localized(locale, `Filled the input: ${result.command}`, `已填入输入框：${result.command}`), "info");
			}
		},
	});
}
