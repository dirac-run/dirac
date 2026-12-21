import type { OpenAiCodexUsageSnapshot } from "@shared/openai-codex-usage"

export const STATUS_LINE_FIELDS = [
	{ key: "model", label: "Model", description: "Provider, model and Fast mode", defaultEnabled: true },
	{ key: "agents", label: "Agents", description: "Active or saved tasklet activity", defaultEnabled: true },
	{ key: "context", label: "Context usage", description: "Current context window used", defaultEnabled: true },
	{
		key: "weeklyRemaining",
		label: "Weekly remaining (Codex)",
		description: "Existing Codex quota snapshot only",
		defaultEnabled: false,
	},
	{ key: "cache", label: "Cache hit rate", description: "Shown only when nonzero", defaultEnabled: false },
	{ key: "cost", label: "Cost", description: "Task cost, shown only when nonzero", defaultEnabled: false },
	{ key: "workspace", label: "Workspace", description: "Workspace folder name", defaultEnabled: true },
	{ key: "branch", label: "Git branch", description: "Current branch when available", defaultEnabled: true },
	{ key: "diff", label: "Git diff", description: "Changed files and line counts", defaultEnabled: false },
	{ key: "hints", label: "Keyboard hints", description: "History, files and command shortcuts", defaultEnabled: true },
] as const

export type StatusLineField = (typeof STATUS_LINE_FIELDS)[number]["key"]
export type StatusLinePreferences = Record<StatusLineField, boolean>

export const DEFAULT_STATUS_LINE_PREFERENCES: StatusLinePreferences = Object.fromEntries(
	STATUS_LINE_FIELDS.map((field) => [field.key, field.defaultEnabled]),
) as StatusLinePreferences

/** Only the main Codex bucket with an explicitly weekly duration is a weekly quota. */
export function getWeeklyRemainingPercent(snapshot?: OpenAiCodexUsageSnapshot): number | undefined {
	const bucket = snapshot?.rateLimits.find((limit) => limit.limitId === "codex")
	const weekly = [bucket?.primary, bucket?.secondary].find((window) => window?.windowMinutes === 7 * 24 * 60)
	if (!weekly || !Number.isFinite(weekly.usedPercent)) return undefined
	return Math.round(100 - Math.max(0, Math.min(100, weekly.usedPercent)))
}
