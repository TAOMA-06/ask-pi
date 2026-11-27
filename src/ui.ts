import type { Message, Model } from "@earendil-works/pi-ai";
import type {
	CustomEntry,
	EntryRenderOptions,
	ExtensionCommandContext,
	Theme,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Editor,
	type EditorTheme,
	type Focusable,
	Key,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { basename } from "node:path";
import { formatCommandForEditor, type ModelStreamRegistry, runAdvisorTurn } from "./advisor.ts";
import { type AskPiLocale, detectAskPiLocale, localized } from "./i18n.ts";
import type {
	AskPiOverlayResult,
	AskPiSavedCardData,
	AskPiTurn,
	RuntimeCapabilitySnapshot,
} from "./types.ts";

export interface OpenAskPiOverlayParams {
	ctx: ExtensionCommandContext;
	model: Model<string>;
	snapshot: RuntimeCapabilitySnapshot;
	initialQuestion?: string;
	locale?: AskPiLocale;
	onSaveCard: (turn: AskPiTurn) => void;
}

type OverlayMode = "input" | "streaming" | "answer";

function createEditorTheme(theme: Theme): EditorTheme {
	return {
		borderColor: (s: string) => theme.fg("accent", s),
		selectList: {
			selectedPrefix: (t: string) => theme.fg("accent", t),
			selectedText: (t: string) => theme.fg("accent", t),
			description: (t: string) => theme.fg("muted", t),
			scrollInfo: (t: string) => theme.fg("dim", t),
			noMatch: (t: string) => theme.fg("warning", t),
		},
	};
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function wrapContentLines(text: string, innerWidth: number): string[] {
	const lines: string[] = [];
	const normalized = text.replace(/\r\n/g, "\n");
	for (const rawLine of normalized.split("\n")) {
		if (rawLine.length === 0) {
			lines.push("");
			continue;
		}
		for (const wrapped of wrapTextWithAnsi(rawLine, innerWidth)) {
			lines.push(wrapped);
		}
	}
	return lines;
}

function viewportSlice(
	lines: readonly string[],
	scroll: number,
	maxRows: number,
	theme: Theme,
	locale: AskPiLocale,
): { visible: string[]; scroll: number } {
	if (lines.length <= maxRows) {
		return { visible: [...lines], scroll: 0 };
	}
	const viewRows = Math.max(1, maxRows - 2);
	const clampedScroll = clamp(scroll, 0, Math.max(0, lines.length - viewRows));
	const slice = lines.slice(clampedScroll, clampedScroll + viewRows);
	const above = clampedScroll;
	const below = lines.length - (clampedScroll + viewRows);
	return {
		visible: [
			above > 0 ? theme.fg("dim", localized(locale, `  ↑ ${above} lines above`, `  ↑ 上面还有 ${above} 行`)) : "",
			...slice,
			below > 0 ? theme.fg("dim", localized(locale, `  ↓ ${below} lines below`, `  ↓ 下面还有 ${below} 行`)) : "",
		],
		scroll: clampedScroll,
	};
}

export async function openAskPiOverlay(params: OpenAskPiOverlayParams): Promise<AskPiOverlayResult> {
	const { ctx, model, snapshot, initialQuestion, onSaveCard } = params;
	let locale = params.locale ?? detectAskPiLocale(initialQuestion, snapshot.locale);

	return ctx.ui.custom<AskPiOverlayResult>(
		(tui, theme, _keybindings, done) => {
			let mode: OverlayMode = initialQuestion ? "streaming" : "input";
			let history: Message[] = [];
			let currentTurn: AskPiTurn | undefined;
			let streamingQuestion = initialQuestion ?? "";
			let streamingText = "";
			let statusLine = localized(locale, "Searching the capability catalog...", "正在检索能力目录...");
			let scrollOffset = 0;
			let actionCursor = 0;
			let cardSavedForTurn = false;
			let activeAbort: AbortController | undefined;
			let disposed = false;

			let cachedLines: string[] | undefined;
			let cachedWidth = -1;
			let outerFocused = false;

			const editor = new Editor(tui, createEditorTheme(theme));

			const invalidateRender = () => {
				cachedLines = undefined;
				tui.requestRender();
			};

			const syncEditorFocus = () => {
				editor.focused = outerFocused && mode === "input";
			};

			const startQuestion = (rawQuestion: string) => {
				const question = rawQuestion.trim();
				if (!question) return;
				locale = detectAskPiLocale(question, snapshot.locale);

				activeAbort?.abort();
				const controller = new AbortController();
				activeAbort = controller;

				mode = "streaming";
				syncEditorFocus();
				streamingQuestion = question;
				streamingText = "";
				statusLine = localized(locale, "Thinking and matching capabilities...", "正在思考并检索匹配能力...");
				scrollOffset = Number.MAX_SAFE_INTEGER;
				actionCursor = 0;
				cardSavedForTurn = false;
				invalidateRender();

				void runAdvisorTurn({
					model,
					modelRegistry: ctx.modelRegistry as unknown as ModelStreamRegistry,
					snapshot,
					locale,
					history,
					question,
					signal: controller.signal,
					onStatus: (nextStatus) => {
						if (disposed || activeAbort !== controller) return;
						statusLine = nextStatus;
						invalidateRender();
					},
					onTextDelta: (fullText) => {
						if (disposed || activeAbort !== controller) return;
						streamingText = fullText;
						scrollOffset = Number.MAX_SAFE_INTEGER;
						invalidateRender();
					},
				}).then(
					(output) => {
						if (disposed || activeAbort !== controller) return;
						activeAbort = undefined;
						if (output.turn.aborted) {
							if (currentTurn) {
								mode = "answer";
								invalidateRender();
							} else {
								done({ action: "close" });
							}
							return;
						}
						if (!output.turn.error) {
							history = output.messages;
						}
						currentTurn = output.turn;
						mode = "answer";
						scrollOffset = 0;
						actionCursor = 0;
						syncEditorFocus();
						invalidateRender();
					},
					(err) => {
						if (disposed || activeAbort !== controller) return;
						activeAbort = undefined;
						currentTurn = {
							question,
							answer: "",
							actions: [],
							docsRead: [],
							error: err instanceof Error ? err.message : String(err),
						};
						mode = "answer";
						scrollOffset = 0;
						syncEditorFocus();
						invalidateRender();
					},
				);
			};

			editor.onSubmit = (value: string) => {
				const trimmed = value.trim();
				if (!trimmed) return;
				editor.setText("");
				startQuestion(trimmed);
			};

			if (initialQuestion) {
				startQuestion(initialQuestion);
			}

			const component: Component & Focusable & { dispose(): void } = {
				get focused(): boolean {
					return outerFocused;
				},
				set focused(value: boolean) {
					outerFocused = value;
					syncEditorFocus();
				},

				invalidate() {
					cachedLines = undefined;
				},

				dispose() {
					disposed = true;
					activeAbort?.abort();
					activeAbort = undefined;
				},

				handleInput(data: string) {
					if (mode === "input") {
						if (matchesKey(data, Key.escape)) {
							if (currentTurn) {
								mode = "answer";
								syncEditorFocus();
								invalidateRender();
							} else {
								done({ action: "close" });
							}
							return;
						}
						editor.handleInput(data);
						invalidateRender();
						return;
					}

					if (mode === "streaming") {
						if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
							activeAbort?.abort();
							if (currentTurn) {
								mode = "answer";
								invalidateRender();
							} else {
								done({ action: "close" });
							}
							return;
						}
						if (matchesKey(data, Key.up) || matchesKey(data, Key.pageUp)) {
							scrollOffset = Math.max(0, scrollOffset - 3);
							invalidateRender();
						} else if (matchesKey(data, Key.down) || matchesKey(data, Key.pageDown)) {
							scrollOffset += 3;
							invalidateRender();
						}
						return;
					}

					// Answer mode
					const actions = currentTurn?.actions ?? [];
					if (matchesKey(data, Key.escape) || data === "q") {
						done({ action: "close" });
						return;
					}

					if (matchesKey(data, Key.tab) || data === "f") {
						mode = "input";
						editor.setText("");
						syncEditorFocus();
						invalidateRender();
						return;
					}

					if (data === "s" || matchesKey(data, Key.ctrl("s"))) {
						if (currentTurn && !currentTurn.error && !cardSavedForTurn) {
							onSaveCard(currentTurn);
							cardSavedForTurn = true;
							invalidateRender();
						}
						return;
					}

					if (actions.length > 0 && matchesKey(data, Key.enter)) {
						const chosen = actions[actionCursor];
						if (chosen) {
							done({ action: "fill", command: formatCommandForEditor(chosen) });
						}
						return;
					}

					if (actions.length > 0 && /^[1-9]$/.test(data)) {
						const idx = Number.parseInt(data, 10) - 1;
						if (idx >= 0 && idx < actions.length) {
							done({ action: "fill", command: formatCommandForEditor(actions[idx]) });
						}
						return;
					}

					if (matchesKey(data, Key.up)) {
						if (actions.length > 0) {
							actionCursor = (actionCursor - 1 + actions.length) % actions.length;
						} else {
							scrollOffset = Math.max(0, scrollOffset - 1);
						}
						invalidateRender();
						return;
					}

					if (matchesKey(data, Key.down)) {
						if (actions.length > 0) {
							actionCursor = (actionCursor + 1) % actions.length;
						} else {
							scrollOffset += 1;
						}
						invalidateRender();
						return;
					}

					if (data === "k") {
						scrollOffset = Math.max(0, scrollOffset - 2);
						invalidateRender();
						return;
					}
					if (data === "j") {
						scrollOffset += 2;
						invalidateRender();
						return;
					}
					if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.ctrl("u"))) {
						scrollOffset = Math.max(0, scrollOffset - 8);
						invalidateRender();
						return;
					}
					if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.ctrl("d"))) {
						scrollOffset += 8;
						invalidateRender();
					}
				},

				render(width: number): string[] {
					if (cachedLines && cachedWidth === width) {
						return cachedLines;
					}

					const safeWidth = Math.max(24, width);
					const innerWidth = Math.max(16, safeWidth - 2);
					const envSummary = `${basename(snapshot.cwd)} · ${snapshot.builtins.length} ${localized(locale, "built-ins", "内置")} · ${snapshot.extensionCommands.length} ${localized(locale, "extension commands", "插件命令")} · ${snapshot.skills.length} skills`;
					const addLine = (out: string[], text: string) => {
						out.push(truncateToWidth(text, safeWidth));
					};

					const lines: string[] = [];
					const topTitle = mode === "input" && currentTurn
						? localized(locale, " ask-pi · Follow-up ", " ask-pi · 继续追问 ")
						: localized(locale, " ask-pi · Pi capability advisor (side channel · no context pollution) ", " ask-pi · Pi 能力顾问（侧通道 · 不进上下文） ");
					const ruleLen = Math.max(2, safeWidth - visibleWidth(topTitle) - 1);
					addLine(lines, theme.fg("accent", `─${topTitle}${"─".repeat(ruleLen)}`));
					addLine(lines, theme.fg("dim", ` ${envSummary} | ${snapshot.modelLabel}`));

					if (mode === "input") {
						lines.push("");
						if (currentTurn && !currentTurn.error) {
							addLine(lines, theme.fg("muted", localized(locale, ` Previous question: ${currentTurn.question}`, ` 上一问：${currentTurn.question}`)));
							lines.push("");
						}
						addLine(lines, theme.fg("text", localized(
							locale,
							" Describe your situation or goal (for example: how do I change review mode when permissions keep blocking me?):",
							" 描述你当前的处境或想做的事（例如：权限一直拦截怎么调整审查模式）：",
						)));
						lines.push("");
						for (const edLine of editor.render(innerWidth)) {
							addLine(lines, ` ${edLine}`);
						}
						lines.push("");
						const hint = currentTurn
							? localized(locale, " Enter Send follow-up • Esc Back to previous answer", " Enter 发送追问 • Esc 返回上一条回答")
							: localized(locale, " Enter Send • Esc Close", " Enter 发送 • Esc 关闭");
						addLine(lines, theme.fg("dim", hint));
					} else if (mode === "streaming") {
						lines.push("");
						addLine(lines, theme.fg("accent", localized(locale, ` Question: ${streamingQuestion}`, ` 问：${streamingQuestion}`)));
						addLine(lines, theme.fg("warning", ` ⏳ ${statusLine}`));
						lines.push("");

						const overlayBudget = Math.max(10, Math.floor(tui.terminal.rows * 0.84));
						const maxContentRows = Math.max(4, overlayBudget - 8);
						const bodyLines = streamingText
							? wrapContentLines(streamingText, innerWidth).map((l) => ` ${l}`)
							: [theme.fg("dim", localized(locale, " (Waiting for the model...)", " （等待模型响应...）"))];
						const sliced = viewportSlice(bodyLines, scrollOffset, maxContentRows, theme, locale);
						scrollOffset = sliced.scroll;
						for (const line of sliced.visible) {
							addLine(lines, line);
						}
						lines.push("");
						addLine(lines, theme.fg("dim", localized(locale, " ↑↓ Scroll • Esc Cancel request", " ↑↓ 滚动 • Esc 取消请求")));
					} else {
						const turn = currentTurn!;
						lines.push("");
						addLine(lines, theme.fg("accent", localized(locale, ` Question: ${turn.question}`, ` 问：${turn.question}`)));
						if (turn.docsRead.length > 0) {
							addLine(lines, theme.fg("dim", localized(locale, ` Documents read: ${turn.docsRead.join(", ")}`, ` 已查文档：${turn.docsRead.join(", ")}`)));
						}
						if (cardSavedForTurn) {
							addLine(lines, theme.fg("success", localized(
								locale,
								" ✓ Saved to the current screen record (not added to main-model context)",
								" ✓ 已保存到当前屏幕记录（不会进入主模型上下文）",
							)));
						}
						lines.push("");

						const actions = turn.actions;
						const actionRows = actions.length > 0 ? actions.length + 2 : 0;
						const overlayBudget = Math.max(12, Math.floor(tui.terminal.rows * 0.84));
						const headerFooterRows = 8 + (turn.docsRead.length > 0 ? 1 : 0) + (cardSavedForTurn ? 1 : 0) + actionRows;
						const maxContentRows = Math.max(5, overlayBudget - headerFooterRows);

						if (turn.error) {
							for (const line of wrapContentLines(localized(locale, `Request failed: ${turn.error}`, `请求失败：${turn.error}`), innerWidth)) {
								addLine(lines, theme.fg("error", ` ${line}`));
							}
						} else {
							const rawAnswerLines = wrapContentLines(turn.answer || localized(locale, "(No response)", "（无返回内容）"), innerWidth)
								.map((l) => ` ${l}`);
							const sliced = viewportSlice(rawAnswerLines, scrollOffset, maxContentRows, theme, locale);
							scrollOffset = sliced.scroll;
							for (const line of sliced.visible) {
								addLine(lines, line);
							}
						}

						if (actions.length > 0) {
							lines.push("");
							addLine(lines, theme.fg("muted", localized(
								locale,
								" Recommended entry points (Enter / number keys fill the main input):",
								" 推荐入口（Enter / 数字键 直接填入主输入框）：",
							)));
							for (let i = 0; i < actions.length; i++) {
								const act = actions[i];
								const selected = i === actionCursor;
								const pointer = selected ? theme.fg("accent", " > ") : "   ";
								const idxBadge = theme.fg("dim", `${i + 1}. `);
								const cmdStyled = selected ? theme.fg("accent", theme.bold(act.command)) : theme.fg("text", act.command);
								const labelPart = act.label ? theme.fg("dim", ` — ${act.label}`) : "";
								addLine(lines, `${pointer}${idxBadge}${cmdStyled}${labelPart}`);
							}
						}

						lines.push("");
						const hints = actions.length > 0
							? localized(locale, " ↑↓ Select • Enter Fill • j/k Scroll • f Follow-up • s Save card • Esc Close", " ↑↓ 选命令 • Enter 填入 • j/k 滚屏 • f 追问 • s 存卡片 • Esc 关闭")
							: localized(locale, " ↑↓/j/k Scroll • f Follow-up • s Save card • Esc Close", " ↑↓/j/k 滚屏 • f 追问 • s 存卡片 • Esc 关闭");
						addLine(lines, theme.fg("dim", hints));
					}

					addLine(lines, theme.fg("accent", "─".repeat(safeWidth)));
					cachedLines = lines;
					cachedWidth = width;
					return lines;
				},
			};

			return component;
		},
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "88%",
				minWidth: 56,
				maxHeight: "88%",
			},
			blocked: {
				kind: "question",
				message: localized(locale, "ask-pi is running", "ask-pi 正在运行"),
			},
		},
	);
}

export function renderSavedCard(
	entry: CustomEntry<AskPiSavedCardData>,
	options: EntryRenderOptions,
	theme: Theme,
): Component | undefined {
	const data = entry.data;
	if (!data) return undefined;
	const locale = data.locale ?? detectAskPiLocale(data.question);

	return {
		invalidate() {},
		render(width: number): string[] {
			const safeWidth = Math.max(24, width);
			const innerWidth = Math.max(16, safeWidth - 4);
			const lines: string[] = [];

			const paintLine = (content: string): string => {
				const clipped = truncateToWidth(content, safeWidth);
				return theme.bg("customMessageBg", clipped);
			};

			lines.push(paintLine(theme.fg("borderAccent", "┌─ ") + theme.fg("customMessageLabel", localized(locale, "ask-pi (local display only; excluded from main-model context)", "ask-pi（仅本地展示，不进入主模型上下文）")) + theme.fg("dim", ` · ${data.modelLabel}`)));
			for (const qLine of wrapContentLines(localized(locale, `Question: ${data.question}`, `问：${data.question}`), innerWidth)) {
				lines.push(paintLine(theme.fg("accent", `│ ${qLine}`)));
			}
			lines.push(paintLine(theme.fg("borderMuted", "│")));

			const wrappedAnswer = wrapContentLines(data.answer, innerWidth);
			const collapsedLimit = 8;
			const visibleAnswer = !options.expanded && wrappedAnswer.length > collapsedLimit
				? wrappedAnswer.slice(0, collapsedLimit)
				: wrappedAnswer;

			for (const aLine of visibleAnswer) {
				lines.push(paintLine(theme.fg("customMessageText", `│ ${aLine}`)));
			}

			if (!options.expanded && wrappedAnswer.length > collapsedLimit) {
				const expandDefault = localized(locale, "Expand all", "展开全部");
				const expandHint = options.keyHint("expandTools", expandDefault) || expandDefault;
				lines.push(paintLine(theme.fg("dim", localized(
					locale,
					`│ ... ${wrappedAnswer.length - collapsedLimit} more lines (${expandHint})`,
					`│ ... 还有 ${wrappedAnswer.length - collapsedLimit} 行（${expandHint}）`,
				))));
			}

			if (data.commands.length > 0) {
				lines.push(paintLine(theme.fg("borderMuted", "│")));
				lines.push(paintLine(theme.fg("muted", localized(
					locale,
					`│ Recommended entry points: ${data.commands.join("  ")}`,
					`│ 推荐入口：${data.commands.join("  ")}`,
				))));
			}

			lines.push(paintLine(theme.fg("borderAccent", `└${"─".repeat(Math.max(2, safeWidth - 1))}`)));
			return lines;
		},
	};
}
