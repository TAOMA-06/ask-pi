import type { BuiltinCommandEntry } from "./types.ts";

/**
 * Pi 1.6.1 built-in slash commands (kept explicit because pi-coding-agent
 * does not export BUILTIN_SLASH_COMMANDS from its public root entrypoint).
 */
export const BUILTIN_COMMANDS: readonly BuiltinCommandEntry[] = [
	{
		name: "settings",
		description: "打开设置菜单",
		category: "配置与模式",
	},
	{
		name: "model",
		description: "切换当前对话使用的模型",
		argumentHint: "<provider/model>",
		category: "配置与模式",
	},
	{
		name: "thinking",
		description: "调整思考深度（off/minimal/low/medium/high/xhigh）",
		argumentHint: "<level>",
		category: "配置与模式",
	},
	{
		name: "scoped-models",
		description: "配置 Ctrl+P 轮换的模型范围",
		category: "配置与模式",
	},
	{
		name: "trust",
		description: "管理当前项目的信任状态（影响项目级扩展/配置加载）",
		category: "安全与环境",
	},
	{
		name: "login",
		description: "登录或配置模型 Provider 认证",
		argumentHint: "<provider>",
		category: "安全与环境",
	},
	{
		name: "logout",
		description: "移除模型 Provider 认证",
		category: "安全与环境",
	},
	{
		name: "reload",
		description: "热重载扩展插件、skills、提示词模板、主题与快捷键",
		category: "安全与环境",
	},
	{
		name: "compact",
		description: "手动压缩当前会话上下文（可附带压缩重点提示）",
		category: "会话与上下文",
	},
	{
		name: "new",
		description: "清空当前上下文，开启一个全新会话",
		category: "会话与上下文",
	},
	{
		name: "fork",
		description: "从之前的某条消息分叉创建新会话",
		category: "会话与上下文",
	},
	{
		name: "clone",
		description: "在当前位置完整复制一份会话",
		category: "会话与上下文",
	},
	{
		name: "tree",
		description: "浏览会话树并切换历史分支",
		category: "会话与上下文",
	},
	{
		name: "resume",
		description: "恢复打开之前的历史会话",
		category: "会话与上下文",
	},
	{
		name: "name",
		description: "为当前会话设置显示名称",
		category: "会话与上下文",
	},
	{
		name: "session",
		description: "查看当前会话统计信息与上下文用量",
		category: "会话与上下文",
	},
	{
		name: "export",
		description: "导出会话记录（默认 HTML，或指定 .html/.jsonl 路径）",
		category: "导出与分享",
	},
	{
		name: "import",
		description: "导入 JSONL 会话文件",
		category: "导出与分享",
	},
	{
		name: "share",
		description: "通过 Radius 或 GitHub Gist 分享会话",
		category: "导出与分享",
	},
	{
		name: "copy",
		description: "复制上一条助手回复到剪贴板",
		category: "导出与分享",
	},
	{
		name: "hotkeys",
		description: "查看 Pi 当前所有键盘快捷键",
		category: "帮助与诊断",
	},
	{
		name: "changelog",
		description: "查看 Pi 版本更新日志",
		category: "帮助与诊断",
	},
	{
		name: "bug",
		description: "向 Pi 开发者反馈问题",
		argumentHint: "<description>",
		category: "帮助与诊断",
	},
	{
		name: "quit",
		description: "退出 Pi",
		category: "帮助与诊断",
	},
];
