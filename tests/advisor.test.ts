import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AssistantMessage, AssistantMessageEvent, Model } from "@earendil-works/pi-ai";
import {
	buildAdvisorSystemPrompt,
	extractRecommendedActions,
	formatCommandForEditor,
	type ModelStreamRegistry,
	runAdvisorTurn,
} from "../src/advisor.ts";
import { collectCapabilitySnapshot } from "../src/catalog.ts";

function fakeSource(path: string) {
	return { path, source: "user", scope: "user" as const, origin: "package" as const };
}

function makeFakeModel(): Model<string> {
	return {
		id: "mai-code-2",
		name: "MAI Code 2",
		api: "openai-completions",
		provider: "github-copilot",
		baseUrl: "https://example.invalid",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
	};
}

function makeAssistantMessage(
	content: AssistantMessage["content"],
	stopReason: AssistantMessage["stopReason"] = "stop",
	errorMessage?: string,
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "github-copilot",
		model: "mai-code-2",
		usage: {
			input: 10,
			output: 20,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 30,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		errorMessage,
		timestamp: Date.now(),
	};
}

function createFakeStream(events: AssistantMessageEvent[], finalMsg: AssistantMessage) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const ev of events) {
				yield ev;
			}
		},
		async result() {
			return finalMsg;
		},
	};
}

function buildTestFixture() {
	const root = mkdtempSync(join(tmpdir(), "ask-pi-adv-"));
	const agentDir = join(root, "agent");
	const cwd = join(root, "repo");
	const apsDir = join(agentDir, "npm", "node_modules", "auto-permission-system");
	const diagDir = join(cwd, ".agents", "skills", "diagnosing-bugs");

	mkdirSync(apsDir, { recursive: true });
	mkdirSync(diagDir, { recursive: true });

	writeFileSync(
		join(apsDir, "package.json"),
		JSON.stringify({ name: "auto-permission-system", description: "Permission modes" }),
		"utf8",
	);
	writeFileSync(
		join(apsDir, "llms.txt"),
		"Use /permission-mode to switch between default, advanced-secure (Auto Secure), and YOLO.\n",
		"utf8",
	);
	writeFileSync(
		join(diagDir, "SKILL.md"),
		"---\nname: diagnosing-bugs\ndescription: Debug hard bugs\n---\n# Diagnosing Bugs\n",
		"utf8",
	);

	const snapshot = collectCapabilitySnapshot({
		locale: "zh",
		cwd,
		agentDir,
		commands: [
			{
				name: "permission-mode",
				description: "Switch permission mode",
				source: "extension",
				sourceInfo: fakeSource(join(apsDir, "extensions", "permission-mode.ts")),
			},
			{
				name: "security",
				description: "Inspect Layer 2 policy",
				source: "extension",
				sourceInfo: fakeSource(join(apsDir, "extensions", "guard.ts")),
			},
			{
				name: "skill:diagnosing-bugs",
				description: "Diagnose stubborn bugs",
				source: "skill",
				sourceInfo: fakeSource(join(diagDir, "SKILL.md")),
			},
		],
		allTools: [],
		activeTools: [],
		packageSpecs: ["npm:auto-permission-system"],
		modelLabel: "github-copilot/mai-code-2",
		thinkingLevel: "medium",
		contextUsageSummary: "5%",
	});

	return {
		root,
		snapshot,
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	};
}

test("extractRecommendedActions validates against real commands, normalizes skills, and filters hallucinations", () => {
	const fixture = buildTestFixture();
	try {
		const sampleAnswer = [
			"你可以调整审查模式，或者用调试技能。",
			"",
			"### 推荐入口",
			"- `/permission-mode` — 在 default / advanced-secure / YOLO 之间切换审查模式",
			"- **`/diagnosing-bugs`** — 系统定位疑难 bug",
			"- `/totally-fake-cmd` — 不存在的命令",
			"- `/compact` — 压缩上下文",
			"- `/permission-mode` — 重复项应去重",
		].join("\n");

		const actions = extractRecommendedActions(sampleAnswer, fixture.snapshot);
		assert.deepEqual(
			actions.map((a) => ({ cmd: a.command, kind: a.kind })),
			[
				{ cmd: "/permission-mode", kind: "extension" },
				{ cmd: "/skill:diagnosing-bugs", kind: "skill" },
				{ cmd: "/compact", kind: "builtin" },
			],
		);
		assert.equal(formatCommandForEditor(actions[0]), "/permission-mode");
		assert.equal(formatCommandForEditor(actions[1]), "/skill:diagnosing-bugs ");
	} finally {
		fixture.cleanup();
	}
});

test("extractRecommendedActions recognizes the English recommendation section", () => {
	const fixture = buildTestFixture();
	try {
		const answer = [
			"Use the installed permission command.",
			"",
			"### Recommended entry points",
			"- `/permission-mode advanced-secure` — Switch review mode",
			"- `/security` — Inspect the active policy",
		].join("\n");

		assert.deepEqual(
			extractRecommendedActions(answer, fixture.snapshot).map((action) => action.command),
			["/permission-mode advanced-secure", "/security"],
		);
	} finally {
		fixture.cleanup();
	}
});

test("runAdvisorTurn performs tool-use doc lookup before streaming final answer", async () => {
	const fixture = buildTestFixture();
	try {
		const model = makeFakeModel();
		const capturedContexts: Array<{ messages: unknown[]; hasTools: boolean }> = [];
		let callCount = 0;

		const fakeRegistry: ModelStreamRegistry = {
			streamSimple(_m, context) {
				callCount++;
				capturedContexts.push({
					messages: [...context.messages],
					hasTools: Boolean(context.tools && context.tools.length > 0),
				});
				if (callCount === 1) {
					const toolCallMsg = makeAssistantMessage(
						[
							{
								type: "toolCall",
								id: "tc_1",
								name: "read_capability_doc",
								arguments: { doc_id: "pkg:auto-permission-system/llms.txt" },
							},
						],
						"toolUse",
					);
					return createFakeStream([], toolCallMsg) as never;
				}
				const answerText = "推荐使用 `/permission-mode` 切换。\n\n### 推荐入口\n- `/permission-mode` — 切换 default / advanced-secure / YOLO\n- `/security` — 查看当前生效策略";
				const finalMsg = makeAssistantMessage([{ type: "text", text: answerText }], "stop");
				return createFakeStream(
					[
						{ type: "text_delta", contentIndex: 0, delta: "推荐使用 `/permission-mode` ", partial: finalMsg },
						{ type: "text_delta", contentIndex: 0, delta: "切换。", partial: finalMsg },
					],
					finalMsg,
				) as never;
			},
		};

		const deltas: string[] = [];
		const statuses: string[] = [];
		const result = await runAdvisorTurn({
			model,
			modelRegistry: fakeRegistry,
			snapshot: fixture.snapshot,
			history: [],
			question: "现在一直被权限拦住怎么调整审查模式？",
			onTextDelta: (txt) => deltas.push(txt),
			onStatus: (st) => statuses.push(st),
		});

		assert.equal(callCount, 2);
		assert.deepEqual(result.turn.docsRead, ["pkg:auto-permission-system/llms.txt"]);
		assert.equal(result.turn.actions.length, 2);
		assert.equal(result.turn.actions[0].command, "/permission-mode");
		assert.ok(deltas.length === 2);
		assert.ok(statuses.some((s) => s.includes("pkg:auto-permission-system/llms.txt")));

		// Second call received toolResult containing real llms.txt contents
		const secondMessages = capturedContexts[1].messages as Array<{ role: string; content?: Array<{ text?: string }> }>;
		const toolResultMsg = secondMessages.find((m) => m.role === "toolResult");
		assert.ok(toolResultMsg);
		assert.match(toolResultMsg.content?.[0]?.text ?? "", /advanced-secure/);

		// Multi-turn follow-up reuses side-channel history cleanly
		const followUp = await runAdvisorTurn({
			model,
			modelRegistry: {
				streamSimple(_m, ctx) {
					assert.ok(ctx.messages.length >= 4);
					const msg = makeAssistantMessage([{ type: "text", text: "用 `/security` 查看规则。\n\n### 推荐入口\n- `/security` — 查看最近 10 条审计记录" }]);
					return createFakeStream([], msg) as never;
				},
			},
			snapshot: fixture.snapshot,
			history: result.messages,
			question: "怎么看是哪条规则拦的？",
		});
		assert.equal(followUp.turn.actions[0].command, "/security");
	} finally {
		fixture.cleanup();
	}
});

test("runAdvisorTurn rejects unallowlisted doc_id safely and handles abort / max tool rounds", async () => {
	const fixture = buildTestFixture();
	try {
		const model = makeFakeModel();

		// 1. Disallowed doc_id returns isError: true toolResult and continues
		let round = 0;
		const seenToolErrors: boolean[] = [];
		const unallowlistedRegistry: ModelStreamRegistry = {
			streamSimple(_m, ctx) {
				round++;
				if (round === 1) {
					return createFakeStream(
						[],
						makeAssistantMessage(
							[{ type: "toolCall", id: "tc_bad", name: "read_capability_doc", arguments: { doc_id: "/etc/passwd" } }],
							"toolUse",
						),
					) as never;
				}
				const tr = ctx.messages.find((m) => m.role === "toolResult");
				if (tr && tr.role === "toolResult") seenToolErrors.push(tr.isError);
				return createFakeStream([], makeAssistantMessage([{ type: "text", text: "请使用 `/permission-mode`。" }])) as never;
			},
		};
		const badDocRes = await runAdvisorTurn({
			model,
			modelRegistry: unallowlistedRegistry,
			snapshot: fixture.snapshot,
			history: [],
			question: "test",
		});
		assert.deepEqual(seenToolErrors, [true]);
		assert.deepEqual(badDocRes.turn.docsRead, []);

		// 2. Abort signal returns aborted: true cleanly
		const abortCtrl = new AbortController();
		abortCtrl.abort();
		const abortRes = await runAdvisorTurn({
			model,
			modelRegistry: {
				streamSimple() {
					return createFakeStream([], makeAssistantMessage([], "aborted")) as never;
				},
			},
			snapshot: fixture.snapshot,
			history: [],
			question: "abort me",
			signal: abortCtrl.signal,
		});
		assert.equal(abortRes.turn.aborted, true);

		// 3. Exhausting MAX_TOOL_ROUNDS triggers final no-tools fallback call
		let calls = 0;
		let finalCallHadTools: boolean | undefined;
		const loopRegistry: ModelStreamRegistry = {
			streamSimple(_m, ctx) {
				calls++;
				if (calls <= 4) {
					return createFakeStream(
						[],
						makeAssistantMessage(
							[{ type: "toolCall", id: `tc_${calls}`, name: "read_capability_doc", arguments: { doc_id: "skill:diagnosing-bugs" } }],
							"toolUse",
						),
					) as never;
				}
				finalCallHadTools = Boolean(ctx.tools && ctx.tools.length > 0);
				return createFakeStream([], makeAssistantMessage([{ type: "text", text: "兜底输出 `/skill:diagnosing-bugs`" }])) as never;
			},
		};
		const loopRes = await runAdvisorTurn({
			model,
			modelRegistry: loopRegistry,
			snapshot: fixture.snapshot,
			history: [],
			question: "loop guard",
		});
		assert.equal(calls, 5);
		assert.equal(finalCallHadTools, false);
		assert.equal(loopRes.turn.actions[0].command, "/skill:diagnosing-bugs");

		// System prompt sanity check
		const sysPrompt = buildAdvisorSystemPrompt(fixture.snapshot);
		assert.match(sysPrompt, /read_capability_doc/);
		assert.match(sysPrompt, /### 推荐入口/);
	} finally {
		fixture.cleanup();
	}
});

test("English is the default distribution language while Chinese questions request Chinese advice", async () => {
	const fixture = buildTestFixture();
	try {
		const englishPrompt = buildAdvisorSystemPrompt(fixture.snapshot, "en");
		assert.match(englishPrompt, /Recommended entry points/);
		assert.match(englishPrompt, /## Current environment/);

		const locales: string[] = [];
		for (const question of ["How do I change permission mode?", "怎么切换权限模式？"]) {
			await runAdvisorTurn({
				model: makeFakeModel(),
				modelRegistry: {
					streamSimple(_model, context) {
						locales.push(context.systemPrompt.includes("Recommended entry points") ? "en" : "zh");
						return createFakeStream(
							[],
							makeAssistantMessage([{ type: "text", text: "No detailed workflow is needed." }]),
						) as never;
					},
				},
				snapshot: fixture.snapshot,
				history: [],
				question,
			});
		}
		assert.deepEqual(locales, ["en", "zh"]);
	} finally {
		fixture.cleanup();
	}
});
