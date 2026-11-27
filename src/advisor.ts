import type {
	AssistantMessage,
	AssistantMessageEventStream,
	Context,
	Message,
	Model,
	SimpleStreamOptions,
	Tool,
	ToolCall,
	ToolResultMessage,
} from "@earendil-works/pi-ai";
import { formatCatalogForPrompt, readAllowlistedDoc } from "./catalog.ts";
import type {
	AskPiTurn,
	CommandKind,
	RecommendedAction,
	RuntimeCapabilitySnapshot,
} from "./types.ts";

const MAX_TOOL_ROUNDS = 4;
const MAX_ACTIONS = 8;

export const READ_DOC_TOOL: Tool = {
	name: "read_capability_doc",
	description:
		"按目录中列出的 doc_id 读取某个 skill 或插件的详细文档（如 SKILL.md、llms.txt、README.md）。在解释具体模式、参数、子命令或流程前务必先调用此工具核实。",
	parameters: {
		type: "object",
		properties: {
			doc_id: {
				type: "string",
				description: "目录中括号里列出的文档 ID，例如 pkg:auto-permission-system/llms.txt 或 skill:ask-matt",
			},
		},
		required: ["doc_id"],
		additionalProperties: false,
	},
};

export interface ModelStreamRegistry {
	streamSimple(
		model: Model<string>,
		context: Context,
		options?: SimpleStreamOptions & { cacheRetention?: "none" | "short" | "long" },
	): AssistantMessageEventStream;
}

export interface RunAdvisorTurnParams {
	model: Model<string>;
	modelRegistry: ModelStreamRegistry;
	snapshot: RuntimeCapabilitySnapshot;
	history: Message[];
	question: string;
	signal?: AbortSignal;
	onTextDelta?: (fullText: string) => void;
	onStatus?: (status: string) => void;
}

export interface RunAdvisorTurnOutput {
	turn: AskPiTurn;
	messages: Message[];
}

export function buildAdvisorSystemPrompt(snapshot: RuntimeCapabilitySnapshot): string {
	return `你是 ask-pi —— 专为当前 Pi 会话服务的能力路由顾问（设计理念参考 ask-matt）。
你的职责是根据用户描述的当前处境，从“下面列出的真实已安装能力目录”中，精准推荐最合适的命令、插件、skill 或工作流。

## 核心原则（必须严格遵守）
1. **先查文档再讲细节**：目录中的摘要只做定位。只要需要说明某个命令/插件/skill 的具体模式（如 \`/permission-mode\` 的几个模式区别）、子命令、参数、快捷键或步骤流程，**必须先调用 \`read_capability_doc\` 读取对应的 \`doc_id\`**（如 \`llms.txt\`、\`SKILL.md\`、\`README.md\`），不要凭记忆猜！
2. **绝不编造**：只推荐目录中真实存在的内置命令、插件命令、Prompt 模板、Skill 或被动增强插件。绝对不要捏造不存在的 \`/xxx\` 命令。
3. **直给结论、简洁清晰**：默认用中文回答（除非用户用英文提问），紧扣用户当下的问题：
   - 直接点名最合适的 **1~3 个**方案，说明**用哪个**、**怎么用（模式/参数）**、**为什么选它而不是相近选项**。
   - 如果是连续工作流，按顺序列出先后步骤。
   - 如果最佳解法其实是某个无斜杠命令的被动插件/工具（例如 \`pi-lsp\`、\`pi-memory\`、\`checkpoint-pi\`），明确告知它是自动生效还是需要怎么触发，同时若有配套内置命令也一并指出。
4. **结尾固定格式（方便一键填入输入框）**：
   在回答末尾务必单独附一个小节：
   ### 推荐入口
   每行严格使用如下格式列出 1~5 个最推荐的可执行斜杠命令或 skill（把最直接的一项放在第一行）：
   - \`/命令名 [可选参数]\` — 一句话用途说明

---

${formatCatalogForPrompt(snapshot)}`;
}

function extractTextFromAssistant(msg: AssistantMessage): string {
	return msg.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map((part) => part.text)
		.join("")
		.trim();
}

function normalizeCandidateCommand(
	rawCommand: string,
	snapshot: RuntimeCapabilitySnapshot,
): { command: string; kind: CommandKind } | undefined {
	const trimmed = rawCommand.trim().replace(/^`+|`+$/g, "").trim();
	if (!trimmed.startsWith("/")) return undefined;

	const spaceIdx = trimmed.search(/\s/);
	const rawName = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).trim();
	const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx).trim();
	if (!rawName) return undefined;

	let resolvedName: string | undefined;
	if (snapshot.validCommandNames.has(rawName)) {
		resolvedName = rawName;
	} else if (!rawName.startsWith("skill:") && snapshot.validCommandNames.has(`skill:${rawName}`)) {
		resolvedName = `skill:${rawName}`;
	}

	if (!resolvedName) return undefined;
	const kind = snapshot.commandKinds.get(resolvedName) ?? "extension";

	// Strip placeholder hints like <provider/model> or [可选参数] when preparing runnable command
	const cleanedRest = rest
		.replace(/^(\[[^\]]*\]|<[^>]*>)\s*/g, "")
		.trim();

	const fullCommand = cleanedRest ? `/${resolvedName} ${cleanedRest}` : `/${resolvedName}`;
	return { command: fullCommand, kind };
}

export function extractRecommendedActions(
	answerText: string,
	snapshot: RuntimeCapabilitySnapshot,
): RecommendedAction[] {
	const results: RecommendedAction[] = [];
	const seenCommands = new Set<string>();

	const sectionMatch = answerText.match(/^###\s*推荐入口\s*$([\s\S]*)/m);
	const primaryRegion = sectionMatch ? sectionMatch[1] : answerText;

	const pushCandidate = (rawCmd: string, label?: string) => {
		if (results.length >= MAX_ACTIONS) return;
		const normalized = normalizeCandidateCommand(rawCmd, snapshot);
		if (!normalized) return;
		if (seenCommands.has(normalized.command)) return;
		seenCommands.add(normalized.command);
		results.push({
			command: normalized.command,
			label: label?.trim() || undefined,
			kind: normalized.kind,
		});
	};

	const scanLines = (region: string) => {
		for (const line of region.split(/\r?\n/)) {
			const bulletMatch = line.match(/^\s*(?:[-*]|\d+\.)\s+(?:\*\*)?`(\/[^`\n]+)`(?:\*\*)?(?:\s*[—\-–:]+\s*(.+))?$/);
			if (bulletMatch) {
				pushCandidate(bulletMatch[1], bulletMatch[2]);
				continue;
			}
			const inlineTicks = line.matchAll(/`(\/[A-Za-z0-9:_-]+(?:\s+[^`\n]{1,40})?)`/g);
			for (const match of inlineTicks) {
				pushCandidate(match[1]);
			}
		}
	};

	scanLines(primaryRegion);
	if (results.length === 0 && primaryRegion !== answerText) {
		scanLines(answerText);
	}

	return results;
}

export function formatCommandForEditor(action: RecommendedAction): string {
	const cmd = action.command.trim();
	if (action.kind === "skill" && !cmd.includes(" ")) {
		return `${cmd} `;
	}
	return cmd;
}

export async function runAdvisorTurn(params: RunAdvisorTurnParams): Promise<RunAdvisorTurnOutput> {
	const systemPrompt = buildAdvisorSystemPrompt(params.snapshot);
	const workingMessages: Message[] = [
		...params.history,
		{
			role: "user",
			content: params.question.trim(),
			timestamp: Date.now(),
		},
	];
	const docsRead: string[] = [];

	const streamOneRound = async (allowTools: boolean): Promise<{ msg: AssistantMessage; streamedText: string }> => {
		const stream = params.modelRegistry.streamSimple(
			params.model,
			{
				systemPrompt,
				messages: workingMessages,
				...(allowTools ? { tools: [READ_DOC_TOOL] } : {}),
			},
			{
				signal: params.signal,
				cacheRetention: "none",
				...(params.model.reasoning ? { reasoning: "low" as const } : {}),
			},
		);

		let streamedText = "";
		for await (const event of stream) {
			if (params.signal?.aborted) break;
			if (event.type === "text_delta") {
				streamedText += event.delta;
				params.onTextDelta?.(streamedText);
			}
		}
		const msg = await stream.result();
		return { msg, streamedText };
	};

	for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
		params.onStatus?.(round === 0 ? "正在思考并检索匹配能力..." : "正在结合文档整理建议...");
		const { msg, streamedText } = await streamOneRound(true);

		if (msg.stopReason === "aborted" || params.signal?.aborted) {
			return {
				turn: {
					question: params.question,
					answer: "",
					actions: [],
					docsRead,
					aborted: true,
				},
				messages: workingMessages,
			};
		}

		if (msg.stopReason === "error") {
			return {
				turn: {
					question: params.question,
					answer: "",
					actions: [],
					docsRead,
					error: msg.errorMessage || "模型请求失败",
				},
				messages: workingMessages,
			};
		}

		workingMessages.push(msg);

		const toolCalls = msg.content.filter((part): part is ToolCall => part.type === "toolCall");
		if (msg.stopReason === "toolUse" && toolCalls.length > 0) {
			for (const call of toolCalls) {
				const rawDocId = typeof call.arguments?.doc_id === "string" ? call.arguments.doc_id.trim() : "";
				if (!rawDocId) {
					const errResult: ToolResultMessage = {
						role: "toolResult",
						toolCallId: call.id,
						toolName: call.name,
						content: [{ type: "text", text: "缺少 doc_id 参数。" }],
						isError: true,
						timestamp: Date.now(),
					};
					workingMessages.push(errResult);
					continue;
				}

				params.onStatus?.(`正在查阅文档：${rawDocId}...`);
				const docResult = readAllowlistedDoc(params.snapshot, rawDocId);
				if (docResult.ok && !docsRead.includes(rawDocId)) {
					docsRead.push(rawDocId);
				}

				const toolResult: ToolResultMessage = {
					role: "toolResult",
					toolCallId: call.id,
					toolName: call.name,
					content: [
						{
							type: "text",
							text: docResult.ok
								? `# ${docResult.title} (${docResult.id})\n\n${docResult.content}`
								: docResult.error || "读取文档失败",
						},
					],
					isError: !docResult.ok,
					timestamp: Date.now(),
				};
				workingMessages.push(toolResult);
			}
			continue;
		}

		const answer = extractTextFromAssistant(msg) || streamedText.trim();
		return {
			turn: {
				question: params.question,
				answer,
				actions: extractRecommendedActions(answer, params.snapshot),
				docsRead,
			},
			messages: workingMessages,
		};
	}

	// Safety net: if tool rounds exhausted, force a final answer without tools.
	params.onStatus?.("正在生成最终建议...");
	const { msg: finalMsg, streamedText: finalStreamed } = await streamOneRound(false);
	if (finalMsg.stopReason === "aborted" || params.signal?.aborted) {
		return {
			turn: {
				question: params.question,
				answer: "",
				actions: [],
				docsRead,
				aborted: true,
			},
			messages: workingMessages,
		};
	}
	if (finalMsg.stopReason === "error") {
		return {
			turn: {
				question: params.question,
				answer: "",
				actions: [],
				docsRead,
				error: finalMsg.errorMessage || "模型请求失败",
			},
			messages: workingMessages,
		};
	}
	workingMessages.push(finalMsg);
	const finalAnswer = extractTextFromAssistant(finalMsg) || finalStreamed.trim();
	return {
		turn: {
			question: params.question,
			answer: finalAnswer,
			actions: extractRecommendedActions(finalAnswer, params.snapshot),
			docsRead,
		},
		messages: workingMessages,
	};
}
