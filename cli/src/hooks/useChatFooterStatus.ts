import { modelSupportsInferenceSpeed, type ModelInfo } from "@shared/api"
import { DiracMessageType, TaskStatus, type ExtensionState } from "@shared/ExtensionMessage"
import { getApiMetrics, getLastApiReqTotalTokens } from "@shared/getApiMetrics"
import { getProviderDefaultModelId, getProviderModelIdKey, getProviderModelInfoKey } from "@shared/storage"
import type { Mode } from "@shared/storage/types"
import type { Controller } from "@/core/controller"
import { StateManager } from "@/core/storage/StateManager"
import { useEffect, useMemo, useState } from "react"
import { providerModels } from "../utils/model-metadata"
import { getGitBranch, getGitDiffStats, type GitDiffStats } from "../utils/git"

const DEFAULT_CONTEXT_WINDOW = 200000

interface UseChatFooterStatusProps {
	ctrl?: Controller | null
	mode: Mode
	taskState: Partial<ExtensionState>
}

interface ChatFooterStatus {
	provider: string
	modelId: string
	fastModeEnabled: boolean
	lastApiReqTotalTokens: number
	contextWindowSize: number
	totalCost: number
	cacheHitRate: number
	workspacePath: string
	gitBranch: string | null
	gitDiffStats: GitDiffStats | null
	taskStatus: ExtensionState["taskStatus"]
}

export function useChatFooterStatus({ ctrl, mode, taskState }: UseChatFooterStatusProps): ChatFooterStatus {
	const configuration = ctrl?.task?.getWorkingConfiguration().apiConfiguration ?? taskState.apiConfiguration ?? StateManager.get().getApiConfiguration()
	const provider = configuration[`${mode}ModeApiProvider`]
	const modelId = provider ? configuration[getProviderModelIdKey(provider, mode)] ?? getProviderDefaultModelId(provider) ?? "" : ""
	const inferenceSpeed = configuration[`${mode}ModeInferenceSpeed`]
	const fastModeEnabled = inferenceSpeed === "fast" && !!provider && modelSupportsInferenceSpeed(provider, modelId)

	const workspacePath = ctrl?.task?.cwd ?? process.cwd()

	const [gitBranch, setGitBranch] = useState<string | null>(null)
	const [gitDiffStats, setGitDiffStats] = useState<GitDiffStats | null>(null)

	useEffect(() => {
		setGitBranch(getGitBranch(workspacePath))
		setGitDiffStats(getGitDiffStats(workspacePath))
	}, [workspacePath])

	const lastMsg = (taskState.diracMessages || [])[(taskState.diracMessages || []).length - 1]
	useEffect(() => {
		setGitBranch(getGitBranch(workspacePath))
		setGitDiffStats(getGitDiffStats(workspacePath))
	}, [taskState.diracMessages?.length, taskState.activeVoiceStreamId, lastMsg?.id, workspacePath])

	const metrics = getApiMetrics(taskState.diracMessages || [])
	const lastApiReqTotalTokens = useMemo(
		() => getLastApiReqTotalTokens(taskState.diracMessages || []),
		[taskState.diracMessages],
	)
	const contextWindowSize = useMemo(() => {
		const messages = taskState.diracMessages || []
		for (let index = messages.length - 1; index >= 0; index--) {
			const message = messages[index]
			if (message.content.type === DiracMessageType.API_STATUS && message.content.status.contextWindow) {
				return message.content.status.contextWindow
			}
		}

		const modelInfoKey = provider && getProviderModelInfoKey(provider, mode)
		if (modelInfoKey) {
			const configModelInfo = (configuration as Record<string, unknown>)[modelInfoKey] as ModelInfo | undefined
			if (configModelInfo?.contextWindow) return configModelInfo.contextWindow
		}

		const providerData = provider && providerModels[provider]
		if (providerData && modelId in providerData.models) {
			const modelInfo = providerData.models[modelId] as ModelInfo
			if (modelInfo?.contextWindow) return modelInfo.contextWindow
		}
		return DEFAULT_CONTEXT_WINDOW
	}, [configuration, provider, modelId, mode, taskState.diracMessages])

	return {
		provider: provider ?? "",
		modelId,
		fastModeEnabled,
		lastApiReqTotalTokens,
		contextWindowSize,
		totalCost: metrics.totalCost,
		cacheHitRate: metrics.cacheHitRate,
		workspacePath,
		gitBranch,
		gitDiffStats,
		taskStatus: taskState.taskStatus ?? TaskStatus.IDLE,
	}
}
