import React from "react"
import { Box, Text } from "ink"
import path from "node:path"
import stringWidth from "string-width"
import type { TaskStatus } from "@shared/ExtensionMessage"
import type { OpenAiCodexUsageSnapshot } from "@shared/openai-codex-usage"
import type { OpenaiReasoningEffort } from "@shared/storage/types"
import { projectTaskStatus } from "@shared/taskStatusProjection"
import type { TaskletActivitySummary } from "@shared/taskletObservation"
import { theme } from "../constants/theme"
import { useTerminalSize } from "../hooks/useTerminalSize"
import { createContextBar } from "../utils/display"
import type { GitDiffStats } from "../utils/git"
import { DEFAULT_STATUS_LINE_PREFERENCES, getWeeklyRemainingPercent, type StatusLinePreferences } from "../utils/statusline"
import type { VimMode } from "../utils/vim-editor"
import { TaskStatusIndicator } from "./modular-ui/TaskStatusIndicator"

export interface ChatFooterProps {
	mode: "act" | "plan"
	modelId: string
	reasoningEffort?: OpenaiReasoningEffort
	fastModeEnabled: boolean
	provider: string
	lastApiReqTotalTokens: number
	contextWindowSize: number
	totalCost: number
	cacheHitRate: number
	workspacePath: string
	gitBranch: string | null
	gitDiffStats: GitDiffStats | null
	autoApproveAll: boolean
	yoloMode: boolean
	quietMode: boolean
	taskStatus?: TaskStatus
	taskletActivity?: TaskletActivitySummary | null
	show?: boolean
	isGoalActive?: boolean
	vimMode?: VimMode
	preferences?: StatusLinePreferences
	codexUsage?: OpenAiCodexUsageSnapshot
}

/** Clip by terminal cells, not UTF-16 units; no footer row may wrap. */
function clipLabel(label: string, width: number): string {
	if (width <= 0) return ""
	if (stringWidth(label) <= width) return label
	let clipped = ""
	for (const character of label) {
		if (stringWidth(clipped + character) >= width) break
		clipped += character
	}
	return `${clipped}…`
}

function joinFields(fields: string[]): string {
	return fields.filter(Boolean).join(" · ")
}

/** Keep complete high-priority fields and omit lower-priority fields that do not fit. */
function fitFields(fields: string[], width: number): string {
	let result = ""
	for (const field of fields.filter(Boolean)) {
		const next = joinFields([result, field])
		if (stringWidth(next) <= width) result = next
	}
	return result
}

function formatAgentActivity(activity: TaskletActivitySummary | null | undefined, showInactive: boolean): string {
	if (!activity) return ""
	if (activity.availability !== "live") return "Agents · saved"
	if (!activity.activeCount && !showInactive) return ""
	return `Agents · ${activity.activeCount} active`
}

function formatModelLabel(model: string, effort: string, fast: boolean, width: number): string {
	if (!model) return effort ? fitFields([`Effort ${effort}`], width) : ""
	const suffix = `${effort ? ` (${effort})` : ""}${fast ? " fast" : ""}`
	const available = width - stringWidth(suffix)
	return available > 0 ? clipLabel(model, available) + suffix : clipLabel(model, width)
}

export const ChatFooter: React.FC<ChatFooterProps> = ({
	mode,
	modelId,
	reasoningEffort,
	fastModeEnabled,
	provider,
	lastApiReqTotalTokens,
	contextWindowSize,
	totalCost,
	cacheHitRate,
	workspacePath,
	gitBranch,
	gitDiffStats,
	autoApproveAll,
	yoloMode,
	quietMode,
	taskStatus,
	taskletActivity,
	show = true,
	isGoalActive = false,
	vimMode,
	preferences = DEFAULT_STATUS_LINE_PREFERENCES,
	codexUsage,
}) => {
	const { columns } = useTerminalSize()
	if (!show) return null
	const width = Math.max(1, columns - 2)
	const compact = columns < 64
	const compactGoal = isGoalActive && !preferences.goalDetails
	const cost = preferences.cost && totalCost > 0 ? (totalCost < 0.001 ? "<$0.001" : `$${totalCost.toFixed(3)}`) : ""
	const modeLabel = mode === "plan" ? "Plan" : "Act"
	const historyHint = columns < 48 ? "Ctrl+↑↓ prompts" : columns < 90 ? "Ctrl+↑/↓ history" : "Ctrl+↑/↓ previous prompts"
	const workspaceName = workspacePath.includes("\\") ? path.win32.basename(workspacePath) : path.basename(workspacePath)
	const permissions = [
		autoApproveAll ? (columns < 48 ? "Auto" : "Auto-approve") : "",
		yoloMode ? "YOLO" : "",
		quietMode ? (columns < 64 ? "Quiet" : "Quiet · approvals only") : "",
	]
		.filter(Boolean)
		.join(columns < 48 ? " " : " · ")
	const inactive = preferences.inactive
		? [!autoApproveAll ? "Auto-approve off" : "", !yoloMode ? "YOLO off" : "", !quietMode ? "Quiet off" : ""]
		: []
	const activity = preferences.agents ? formatAgentActivity(taskletActivity, preferences.inactive) : ""
	const model = preferences.model && modelId ? `${provider}: ${modelId}` : ""
	const effort = preferences.reasoningEffort && reasoningEffort ? reasoningEffort : ""
	const status = projectTaskStatus(taskStatus)
	const statusWidth = stringWidth(status.label) + (status.isBusy ? 2 : 0)
	const modeMarker = `${theme.symbols.active} ${modeLabel}`
	const modeWidth = isGoalActive ? 0 : stringWidth(modeMarker) + 3
	const identityWidth = Math.max(0, width - statusWidth - modeWidth - 1)
	const activityLabel = fitFields([compactGoal ? cost : "", activity], identityWidth)
	const modelWidth = identityWidth - (activityLabel ? stringWidth(activityLabel) + 3 : 0)
	const modelLabel = formatModelLabel(model, effort, fastModeEnabled, modelWidth)
	const hasIdentity = Boolean(modelLabel || activityLabel)
	const contextPercent = contextWindowSize > 0 ? Math.min(100, (lastApiReqTotalTokens / contextWindowSize) * 100) : 0
	const weeklyRemaining =
		preferences.weeklyRemaining && provider === "openai-codex" ? getWeeklyRemainingPercent(codexUsage) : undefined

	const resources = fitFields(
		[
			preferences.context && contextPercent > 0 ? `Context ${contextPercent < 1 ? "<1" : Math.round(contextPercent)}%` : "",
			cost,
			preferences.tokens && lastApiReqTotalTokens > 0 ? `${lastApiReqTotalTokens.toLocaleString()} tokens` : "",
			weeklyRemaining !== undefined ? `Weekly ${weeklyRemaining}% left` : "",
			preferences.cache && cacheHitRate > 0 ? `Cache ${Math.round(Math.min(1, cacheHitRate) * 100)}%` : "",
		],
		width,
	)
	const bar = preferences.contextBar && contextPercent > 0 ? createContextBar(lastApiReqTotalTokens, contextWindowSize) : null
	const showBar = bar && stringWidth(joinFields([resources, bar.filled + bar.empty])) <= width
	const ratio = contextPercent / 100
	const barColor = ratio > theme.contextDanger ? theme.error : ratio > theme.contextWarning ? theme.warning : theme.success
	const workspace = fitFields(
		[
			preferences.workspace ? workspaceName || workspacePath : "",
			preferences.branch && gitBranch ? gitBranch : "",
			preferences.diff && gitDiffStats && gitDiffStats.files > 0
				? `${gitDiffStats.files} file${gitDiffStats.files === 1 ? "" : "s"} +${gitDiffStats.additions} -${gitDiffStats.deletions}`
				: "",
			...inactive,
		],
		Math.max(0, width - (permissions ? stringWidth(permissions) + 3 : 0)),
	)
	const metadata = joinFields([workspace, permissions])
	const goalMarker = `${modeLabel} (Goal)`
	const goalPermissions = compactGoal ? permissions : ""
	const goalPrefix = isGoalActive ? joinFields([goalMarker, goalPermissions]) : ""
	const shortcuts = [
		...(compact && isGoalActive ? ["@ files", historyHint] : [historyHint, "@ files"]),
		"Tab mode",
		compact ? "Shift+Tab auto" : "Shift+Tab auto-approve",
		"/ commands",
		compact ? "" : "Shift+Enter/↓ newline",
		"/quiet",
	]
	const hints = fitFields(
		[
			isGoalActive ? (compact ? "Ctrl+G" : "Ctrl+G details") : "",
			vimMode ? vimMode.toUpperCase() : "",
			...(preferences.hints ? shortcuts : []),
			...(compactGoal ? inactive : []),
		],
		width - (goalPrefix ? stringWidth(goalPrefix) + 3 : 0),
	)

	return (
		<Box flexDirection="column" width={columns}>
			<Box paddingLeft={1} paddingRight={1} width={columns} justifyContent="space-between">
				<Text color={theme.text} wrap="truncate-end">
					<Text bold>{modelLabel}</Text>
					{modelLabel && activityLabel ? " · " : ""}
					<Text color={theme.muted}>{activityLabel}</Text>
					{hasIdentity && !isGoalActive ? " · " : ""}
					{!isGoalActive && <Text color={mode === "plan" ? theme.plan : theme.primary}>{modeMarker}</Text>}
				</Text>
				<Box flexShrink={0}>
					<TaskStatusIndicator status={taskStatus} />
				</Box>
			</Box>
			{!compactGoal && (resources || showBar) && (
				<Box paddingLeft={1} paddingRight={1} width={columns}>
					<Text color={theme.muted} wrap="truncate-end">
						{resources}
						{showBar && resources ? " · " : ""}
						{showBar && <Text color={barColor}>{bar.filled}</Text>}
						{showBar && bar.empty}
					</Text>
				</Box>
			)}
			{!compactGoal && metadata && (
				<Box paddingLeft={1} paddingRight={1} width={columns}>
					<Text color={theme.muted} wrap="truncate-end">
						{workspace}
						{workspace && permissions ? " · " : ""}
						<Text color={yoloMode ? theme.warning : theme.muted}>{permissions}</Text>
					</Text>
				</Box>
			)}
			{(isGoalActive || preferences.hints) && (
				<Box paddingLeft={1} paddingRight={1} width={columns}>
					<Text color={theme.muted} wrap="truncate-end">
						{isGoalActive && <Text color={mode === "plan" ? theme.plan : theme.primary}>{goalMarker}</Text>}
						{goalPermissions ? " · " : ""}
						<Text color={yoloMode ? theme.warning : theme.muted}>{goalPermissions}</Text>
						{isGoalActive && hints ? " · " : ""}
						{hints}
					</Text>
				</Box>
			)}
		</Box>
	)
}
