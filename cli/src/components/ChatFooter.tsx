import React from "react"
import { Box, Text } from "ink"
import path from "node:path"
import stringWidth from "string-width"
import type { TaskStatus } from "@shared/ExtensionMessage"
import type { OpenAiCodexUsageSnapshot } from "@shared/openai-codex-usage"
import { projectTaskStatus } from "@shared/taskStatusProjection"
import type { TaskletActivitySummary } from "@shared/taskletObservation"
import { theme } from "../constants/theme"
import { useTerminalSize } from "../hooks/useTerminalSize"
import type { GitDiffStats } from "../utils/git"
import { DEFAULT_STATUS_LINE_PREFERENCES, getWeeklyRemainingPercent, type StatusLinePreferences } from "../utils/statusline"
import type { VimMode } from "../utils/vim-editor"
import { TaskStatusIndicator } from "./modular-ui/TaskStatusIndicator"

export interface ChatFooterProps {
	mode: "act" | "plan"
	modelId: string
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

function formatAgentActivity(activity?: TaskletActivitySummary | null): string {
	if (!activity) return ""
	if (activity.availability !== "live") return "Agents · saved"
	if (!activity.activeCount) return ""
	return `Agents · ${activity.activeCount} active`
}

export const ChatFooter: React.FC<ChatFooterProps> = ({
	mode,
	modelId,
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
	const activity = preferences.agents ? formatAgentActivity(taskletActivity) : ""
	const model = preferences.model && modelId ? `${provider}: ${modelId}${fastModeEnabled ? " fast" : ""}` : ""
	const status = projectTaskStatus(taskStatus)
	const statusWidth = stringWidth(status.label) + (status.isBusy ? 2 : 0)
	const modeMarker = `${theme.symbols.active} ${modeLabel}`
	const modeWidth = isGoalActive ? 0 : stringWidth(modeMarker) + 3
	const identityWidth = Math.max(0, width - statusWidth - modeWidth - 1)
	const activityLabel = clipLabel(activity, Math.max(0, identityWidth - 3))
	const modelLabel = clipLabel(model, Math.max(0, identityWidth - (activityLabel ? stringWidth(activityLabel) + 3 : 0)))
	const hasIdentity = Boolean(modelLabel || activityLabel)
	const contextPercent = contextWindowSize > 0 ? Math.min(100, (lastApiReqTotalTokens / contextWindowSize) * 100) : 0
	const weeklyRemaining =
		preferences.weeklyRemaining && provider === "openai-codex" ? getWeeklyRemainingPercent(codexUsage) : undefined

	const resources = fitFields(
		[
			preferences.context && contextPercent > 0 ? `Context ${contextPercent < 1 ? "<1" : Math.round(contextPercent)}%` : "",
			weeklyRemaining !== undefined ? `Weekly ${weeklyRemaining}% left` : "",
			preferences.cache && cacheHitRate > 0 ? `Cache ${Math.round(Math.min(1, cacheHitRate) * 100)}%` : "",
			preferences.cost && totalCost > 0 ? (totalCost < 0.001 ? "<$0.001" : `$${totalCost.toFixed(3)}`) : "",
		],
		width,
	)
	const workspace = fitFields(
		[
			preferences.workspace ? workspaceName || workspacePath : "",
			preferences.branch && gitBranch ? gitBranch : "",
			preferences.diff && gitDiffStats && gitDiffStats.files > 0
				? `${gitDiffStats.files} file${gitDiffStats.files === 1 ? "" : "s"} +${gitDiffStats.additions} -${gitDiffStats.deletions}`
				: "",
		],
		Math.max(0, width - (permissions ? stringWidth(permissions) + 3 : 0)),
	)
	const metadata = joinFields([workspace, permissions])
	const hints = fitFields(
		[
			vimMode ? vimMode.toUpperCase() : "",
			historyHint,
			"@ files",
			"/ commands",
			"Tab mode",
			compact ? "" : "Shift+Enter/↓ newline",
		],
		width,
	)
	const goalMarker = `${modeLabel} (Goal)`
	const goalHints = fitFields(
		[
			columns < 64 ? "Ctrl+G" : "Ctrl+G details",
			vimMode ? vimMode.toUpperCase() : "",
			...(preferences.hints
				? [
						...(compact ? ["@ files", historyHint] : [historyHint, "@ files"]),
						"/ commands",
						compact ? "" : "Shift+Enter/↓ newline",
					]
				: []),
		],
		Math.max(0, width - stringWidth(goalMarker) - (permissions ? stringWidth(permissions) + 3 : 0) - 3),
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
			{isGoalActive ? (
				<Box paddingLeft={1} paddingRight={1} width={columns}>
					<Text color={theme.muted} wrap="truncate-end">
						<Text color={mode === "plan" ? theme.plan : theme.primary}>{goalMarker}</Text>
						{permissions ? " · " : ""}
						<Text color={yoloMode ? theme.warning : theme.muted}>{permissions}</Text>
						{goalHints ? ` · ${goalHints}` : ""}
					</Text>
				</Box>
			) : (
				<React.Fragment>
					{resources && (
						<Box paddingLeft={1} paddingRight={1} width={columns}>
							<Text color={theme.muted} wrap="truncate-end">
								{resources}
							</Text>
						</Box>
					)}
					{metadata && (
						<Box paddingLeft={1} paddingRight={1} width={columns}>
							<Text color={theme.muted} wrap="truncate-end">
								{workspace}
								{workspace && permissions ? " · " : ""}
								<Text color={yoloMode ? theme.warning : theme.muted}>{permissions}</Text>
							</Text>
						</Box>
					)}
					{preferences.hints && (
						<Box paddingLeft={1} paddingRight={1} width={columns}>
							<Text color={theme.muted} wrap="truncate-end">
								{hints}
							</Text>
						</Box>
					)}
				</React.Fragment>
			)}
		</Box>
	)
}
