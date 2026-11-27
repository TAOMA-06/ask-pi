import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { type ModelStreamRegistry, runAdvisorTurn } from "../src/advisor.ts";
import { collectCapabilitySnapshot, ensureNotesFile } from "../src/catalog.ts";
import type { AskPiSavedCardData, AskPiTurn } from "../src/types.ts";
import { openAskPiOverlay, renderSavedCard } from "../src/ui.ts";

const SAVED_CARD_ENTRY_TYPE = "ask-pi-card";

function formatContextUsage(ctx: ExtensionCommandContext): string {
	const usage = ctx.getContextUsage();
	if (!usage) return "未知";
	const pct = usage.percent !== null ? `${usage.percent.toFixed(1)}%` : "未知";
	const tokens = usage.tokens !== null ? `${usage.tokens.toLocaleString()}` : "未知";
	return `${pct} (${tokens} / ${usage.contextWindow.toLocaleString()} tokens)`;
}

function saveTurnAsCard(pi: ExtensionAPI, modelLabel: string, turn: AskPiTurn): void {
	const payload: AskPiSavedCardData = {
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
		description: "问 Pi 当前处境可用哪些命令、插件或 skills（独立侧通道，不污染主上下文）",
		getArgumentCompletions: (prefix: string) => {
			const trimmed = prefix.trim().toLowerCase();
			if ("notes".startsWith(trimmed)) {
				return [{ value: "notes", label: "notes", description: "查看或创建个人速查笔记文件路径" }];
			}
			return null;
		},
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const trimmed = args.trim();
			const agentDir = getAgentDir();

			if (trimmed === "notes") {
				const notes = ensureNotesFile(agentDir);
				const verb = notes.created ? "已创建个人速查笔记模板" : "个人速查笔记路径";
				ctx.ui.notify(`${verb}：${notes.path}`, "info");
				return;
			}

			if (!ctx.model) {
				ctx.ui.notify("当前会话尚未选择模型，请先运行 /model 选择模型后再使用 /ask-pi", "warning");
				return;
			}

			const settings = pi.getSettings();
			const modelLabel = `${ctx.model.provider}/${ctx.model.id}`;
			const snapshot = collectCapabilitySnapshot({
				cwd: ctx.cwd,
				agentDir,
				commands: pi.getCommands(),
				allTools: pi.getAllTools(),
				activeTools: pi.getActiveTools(),
				packageSpecs: settings.packages ?? [],
				modelLabel,
				thinkingLevel: pi.getThinkingLevel(),
				contextUsageSummary: formatContextUsage(ctx),
			});

			if (ctx.mode !== "tui" || !ctx.hasUI) {
				if (!trimmed) {
					ctx.ui.notify("用法：/ask-pi <你的问题或处境>，例如 /ask-pi 现在被权限拦截怎么调整审查模式", "warning");
					return;
				}
				const output = await runAdvisorTurn({
					model: ctx.model,
					modelRegistry: ctx.modelRegistry as unknown as ModelStreamRegistry,
					snapshot,
					history: [],
					question: trimmed,
				});
				if (output.turn.error) {
					ctx.ui.notify(`ask-pi 失败：${output.turn.error}`, "error");
					return;
				}
				saveTurnAsCard(pi, modelLabel, output.turn);
				ctx.ui.notify(output.turn.answer, "info");
				return;
			}

			const result = await openAskPiOverlay({
				ctx,
				model: ctx.model,
				snapshot,
				initialQuestion: trimmed || undefined,
				onSaveCard: (turn) => saveTurnAsCard(pi, modelLabel, turn),
			});

			if (result.action === "fill") {
				ctx.ui.setEditorText(result.command);
				ctx.ui.notify(`已填入输入框：${result.command}`, "info");
			}
		},
	});
}
