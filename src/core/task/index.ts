import { modelProviderSelectionUpdates } from "@core/api/modelProviderSelection"
import type { SubagentRole } from "@shared/subagentRoles"
import type { ChatContent } from "@shared/ChatContent"
import { tmpdir } from "node:os"
import { captureSandboxExecution, assertSandboxExecutionCurrent } from "@shared/SandboxExecution"
import { freezeSandboxTaskPolicy, sandboxTaskPolicyCatalog } from "@shared/SandboxTaskPolicy"
import { captureSandboxTaskPolicy, resolveSandboxTaskPolicy } from "@integrations/terminal/sandbox/taskPolicy"
import { getProviderModelInfoKey } from "@shared/storage/provider-keys"
import { getSavedApiConversationState, getSavedPresentationHistory, readSavedPresentationHistory } from "@core/storage/conversationHistory"
import {
	loadTaskletRecords,
	loadTaskletEvents,
	saveTaskletEvents,
	saveTaskletRecord,
	type TaskletRecord,
	type TaskletEvent,
} from "@core/storage/taskStorage"
import { assertTaskletConfiguration, type TaskletConfiguration, type TaskletStartOptions } from "./TaskletConfiguration"
import { createTaskletId, getTaskScopedStateKey } from "@shared/taskletId"
import { taskletUsageAvailability, taskletUsageTotal, type TaskletUsageSnapshot } from "@shared/taskletUsage"
import { getApiMetrics, getApiUsageKnowledge } from "@shared/getApiMetrics"
import type { TaskletActivitySummary, TaskletInventoryRow, TaskletObservedState } from "@shared/taskletObservation"
import { ApiHandler, type ApiHandlerModel, ApiProviderInfo, buildApiHandler, createRegistryHandler, resolveModeConfig, validateApiConfiguration } from "@core/api"
import { stringifyVsCodeLmModelSelector } from "@shared/vsCodeSelectorUtils"
import { ApiStream } from "@core/api/transform/stream"
import { ContextManager } from "@core/context/context-management/ContextManager"
import { EnvironmentContextTracker } from "@core/context/context-tracking/EnvironmentContextTracker"
import { FileContextTracker } from "@core/context/context-tracking/FileContextTracker"
import { ModelContextTracker } from "@core/context/context-tracking/ModelContextTracker"

import { DiracIgnoreController } from "@core/ignore/DiracIgnoreController"

import { CommandPermissionController } from "@core/permissions"
import type { SlashCommandDirectAction } from "@core/slash-commands"
import { getTaskDirectoryPath, type TaskStorageAddress } from "@core/storage/taskDirectory"
import { createDefaultTextCondensationTemplateRegistry } from "@core/text-condensation/templates"
import { isUtilityTextCondensationAvailable } from "@core/text-condensation/UtilityTextCondensationAvailability"
import { WorkspaceRootManager } from "@core/workspace/WorkspaceRootManager"
import { HostProvider } from "@hosts/host-provider"
import { buildCheckpointManager, shouldUseMultiRoot } from "@integrations/checkpoints/factory"
import { ICheckpointManager } from "@integrations/checkpoints/types"
import { DiffViewProvider } from "@integrations/editor/DiffViewProvider"
import { FileEditProvider } from "@integrations/editor/FileEditProvider"
import {
	type CommandExecutionOptions,
	type CommandExecutionResult,
	CommandExecutor,
	CommandExecutorCallbacks,
	FullCommandExecutorConfig,
	StandaloneTerminalManager,
} from "@integrations/terminal"
import { ITerminalManager } from "@integrations/terminal/types"
import { BrowserSession } from "@services/browser/BrowserSession"
import { UrlContentFetcher } from "@services/browser/UrlContentFetcher"
import { telemetryService } from "@services/telemetry"
import { type ApiConfiguration, type ModelProviderSelection } from "@shared/api"
import { ApiHandlerSettingsKeys } from "@shared/storage/state-keys"
import { getExtensionSourceDir } from "@shared/dirac/constants"
import { TaskStatus, type Card } from "@shared/ExtensionMessage"
import { HistoryItem } from "@shared/HistoryItem"
import { DiracContent, DiracStorageMessage, DiracTextContentBlock, DiracToolResponseContent } from "@shared/messages/content"
import { ShowMessageType } from "@shared/proto/index.host"
import { Logger } from "@shared/services/Logger"
import { type Mode } from "@shared/storage/types"
import { DiracDefaultTool, type DiracToolSpec } from "@shared/tools"

import { DiracAskResponse } from "@shared/WebviewMessage"
import Mutex from "p-mutex"
import { ulid } from "ulid"
import { createHash } from "node:crypto"
import { getErrorMessage } from "@/shared/errors"
import { type SkillMetadata } from "@/shared/skills"

import { StateManager } from "../storage/StateManager"
import type { ITaskHost } from "./types/task-host"
import { ApiConversationManager } from "./ApiConversationManager"
import { AssistantStreamManager } from "./AssistantStreamManager"
import { activateTaskSkill } from "./activateTaskSkill"
import { ContextLoader } from "./ContextLoader"
import { EnvironmentManager } from "./EnvironmentManager"
import { HookManager } from "./HookManager"
import { LifecycleManager, type ResumeTaskOptions } from "./LifecycleManager"
import { LocalConversationCompaction } from "./LocalConversationCompaction"
import { MessageStateHandler, type DiracMessageChange } from "./message-state"
import { materializeModelBoundInput } from "./TaskInputMaterialization"
import { ResponseProcessor } from "./ResponseProcessor"
import {
	assertTaskMutationAuthorized,
	createTaskRequestRuntime,
	TaskMutationGate,
	type TaskRequestRuntime,
} from "./runtime/TaskRequestRuntime"
import {
	buildTaskWorkingConfigurationUpdate,
	cloneConfigurationValue,
	type TaskWorkingConfiguration,
	type TaskWorkingConfigurationPatch,
} from "./runtime/TaskWorkingConfiguration"
import { StreamingMetricsManager } from "./StreamingMetricsManager"
import { StreamResponseHandler } from "./StreamResponseHandler"
import { SteeringDeliveryState, type SteeringClaim } from "./steering"
import { attemptApiRequest } from "./TaskApiRequestAttempt"
import type { TaskConversationPersistenceHooks } from "./TaskConversationPersistence"
import type { TaskExecutionProfile } from "./TaskExecutionProfile"
import { TaskMessenger, TaskletEscalationCleanupError } from "./TaskMessenger"
import { handleMistakeLimitReached } from "./TaskMistakeLimit"
import { type TaskPromptArtifactsContext, writePromptMetadataArtifacts } from "./TaskPromptArtifacts"
import { type TaskRequestBuilderContext } from "./TaskRequestBuilder"
import { recursivelyMakeDiracRequests, type TaskRequestLoopContext } from "./TaskRequestLoop"
import { handleApiRequestError, persistApiStopReason, type TaskRequestOutcomeContext } from "./TaskRequestOutcome"
import { serializeTaskError, type SerializedTaskError, type TaskCancellationIntent, type TaskRunOutcome } from "./TaskRunOutcome"
import { type ReadonlyTaskState, TaskState } from "./TaskState"
import {
	appendQueuedSteeringToNextApiRequest,
	appendQueuedSteeringToUserContent,
	canAcceptSteeringMessage,
	claimSteeringMessages,
	commitAttemptCompletion,
	commitSteeringClaim,
	enqueueSteeringMessage,
	restoreQueuedSteeringFromTranscript,
	rollbackSteeringClaim,
	settleConsumedSteeringClaim,
	type TaskSteeringContext,
} from "./TaskSteering"
import { submitCardResponse, waitForFollowUp } from "./TaskUserInput"
import { submitContextualInput } from "./TaskContextualInput"
import type { ContextualInput, ContextualInputRoute } from "@shared/messages/contextualInput"
import { ToolExecutor } from "./ToolExecutor"
import { SurfaceToolEnvironmentFactory } from "./tools/adapters/SurfaceAdapter"
import { DiracContext } from "./tools/context/DiracContext"
import type { ToolEnvironmentFactory } from "./tools/interfaces/ToolEnvironmentFactory"
import type {
	TaskletInteraction,
	TaskletInspection,
	TaskletTranscript,
	TaskletInteractionResult,
	TaskletInteractionDecision,
	TaskletResolution,
	TaskletSleepOptions,
	TaskletWakeResult,
	TaskletMessage,
	TaskletMessageResult,
} from "./tools/interfaces/IToolEnvironment"
import { inspectTasklet, summarizeTasklet, pageInspectionItems, type TaskletInspectionQuery } from "./TaskletInspection"
import { taskletCommunicationCard } from "./TaskletCommunicationCards"
import { TaskletCommandApprovals } from "./TaskletCommandApprovals"
import { TaskCommandCapabilities } from "./TaskCommandCapabilities"
import { loadTaskCommandCapabilities, saveTaskCommandCapabilities } from "@core/storage/taskStorage"
import type { TaskCommandCapabilitiesCapability } from "./tools/interfaces/TaskCommandCapabilities"
import type { ToolSnapshotDirtyReason } from "./tools/runtime/ToolSnapshot"
import { extractProviderDomainFromUrl } from "./utils"
export type {
	TaskletInteraction,
	TaskletInspection,
	TaskletTranscript,
	TaskletInteractionResult,
	TaskletInteractionDecision,
	TaskletResolution,
} from "./tools/interfaces/IToolEnvironment"

export type ToolResponse = DiracToolResponseContent

import type { TaskCounterparty, TaskInteractionRequest } from "./types/task-messenger"
import { AgentCommunication, type AgentRosterEntry } from "./AgentCommunication"
import { SharedJournal } from "./SharedJournal"

/** Private owner bindings; a tasklet never falls back to foreground publication. */
export interface TaskletExecutionBindings {
	agentCommunication?: AgentCommunication
	sharedJournal?: SharedJournal
	commandApprovals?: import("./tools/interfaces/CommandApprovals").CommandApprovalsCapability
	commandCapabilities?: TaskCommandCapabilitiesCapability
	getPermissionCommandController?: () => CommandPermissionController
	hasPendingInteraction?: () => boolean
	configuration?: TaskletConfiguration
	/** Current immutable owner configuration; inherited only between model requests. */
	getParentWorkingConfiguration?: () => TaskWorkingConfiguration
	retainMutationUntil: (completion: Promise<void>) => void
	counterparty: TaskCounterparty
	withMutationAuthorization: <T>(toolName: DiracToolSpec["id"] | undefined, mutation: () => Promise<T>) => Promise<T>
	storageAddress: Extract<TaskStorageAddress, { kind: "tasklet" }>
	postStateToOwner: () => Promise<void>
	postPresentationToOwner?: () => Promise<void>
	updateBackgroundCommandState: (running: boolean, taskId: string) => void
	usage?: TaskletUsageSnapshot
	/** The host owns and joins asynchronous writes; this notification never starts a model loop. */
	recordUsage?: (usage: TaskletUsageSnapshot) => void
}

export type TaskParams = {
	controller: ITaskHost
	updateTaskHistory: (historyItem: HistoryItem) => Promise<HistoryItem[]>
	postStateToWebview: () => Promise<void>
	postPresentationToWebview?: () => Promise<void>
	reinitExistingTaskFromId: (taskId: string) => Promise<void>
	cancelTask: () => Promise<void>
	shellIntegrationTimeout: number
	terminalReuseEnabled: boolean
	terminalOutputLineLimit: number
	defaultTerminalProfile: string
	vscodeTerminalExecutionMode: "vscodeTerminal" | "backgroundExec"
	cwd: string
	stateManager: StateManager
	workingConfiguration: TaskWorkingConfiguration
	workspaceManager?: WorkspaceRootManager
	task?: string
	images?: string[]
	files?: string[]
	historyItem?: HistoryItem
	taskId: string
	conversationUlid?: string
	releaseTaskLock?: () => Promise<void>
	pinnedContext?: string
	getPinnedContext?: () => Promise<string | undefined>
	executionProfile?: TaskExecutionProfile
	tasklet?: TaskletExecutionBindings
	toolEnvironmentFactory?: ToolEnvironmentFactory
	toolSelectionPolicy?: import("./tools/runtime/ToolSelectionPolicy").ToolSelectionPolicy
	onContextCompacted?: () => void
	switchToActMode?: () => Promise<boolean>
	enqueuePreRequestSteeringMessages?: () => Promise<void>
	updateBackgroundCommandState?: (running: boolean, taskId: string) => void
	/** Root lifecycle presentation around genuine user escalation, never child-local waiting. */
	duringTaskletUserInteraction?: <T>(operation: () => Promise<T>) => Promise<T>
	conversationPersistenceHooks?: TaskConversationPersistenceHooks
}

export class Task {
	// Core task variables
	readonly taskId: string
	readonly storageAddress: TaskStorageAddress
	readonly commandCapabilities: TaskCommandCapabilitiesCapability
	private readonly ownedCommandCapabilities?: TaskCommandCapabilities
	// Sequence number for prompt-metadata debug artifacts — see promptArtifactsContext.
	// Each API request within a task gets its own file instead of overwriting the last.
	private promptArtifactSeq = 0
	private diracContext: DiracContext
	readonly ulid: string
	private taskIsFavorited?: boolean
	public cwd: string
	private taskInitializationStartTime: number

	taskState: TaskState
	private workingConfiguration: TaskWorkingConfiguration
	private activeRequestRuntime?: TaskRequestRuntime

	/** Read-only view of task state for consumers outside the task layer. */
	get stateView(): ReadonlyTaskState {
		return this.taskState
	}

	private readonly conversationPersistenceHooks?: TaskConversationPersistenceHooks
	private readonly releaseTaskLock?: () => Promise<void>
	private persistenceRetirementPromise?: Promise<void>
	readonly taskletHost?: TaskletHost
	private agentCommunicationClosed = false
	private taskRunAdmitted = false

	private get agentCommunication(): AgentCommunication | undefined {
		return this.ownerBindings?.agentCommunication ?? this.taskletHost?.agentCommunication
	}

	private get agentAddress(): string {
		return this.executionProfile === "tasklet" ? this.taskId : "Dirac"
	}

	getAgentCommunicationState(): Pick<AgentRosterEntry, "status" | "accepts_messages"> {
		const state = this.taskState
		return {
			status: this.agentCommunication?.isWaiting(this.agentAddress) ? "waiting_for_message"
				: this.taskRunAdmitted && state.status === TaskStatus.IDLE ? "starting" : state.status,
			accepts_messages: !this.agentCommunicationClosed && !state.abort && !state.cancellationIntent &&
				!state.completionCommitted && !state.runOutcome &&
				(state.status !== TaskStatus.IDLE || this.taskRunAdmitted) &&
				![TaskStatus.COMPLETED, TaskStatus.CANCELLED, TaskStatus.CANCELLING].includes(state.status),
		}
	}

	// ONE mutex for ALL state modifications to prevent race conditions
	private stateMutex = new Mutex()
	private readonly mutationGate = new TaskMutationGate()

	/**
	 * Execute function with exclusive lock on all task state
	 * Use this for ANY state modification to prevent races
	 */
	private async withStateLock<T>(fn: () => T | Promise<T>): Promise<T> {
		return await this.stateMutex.withLock(fn)
	}

	private get steeringContext(): TaskSteeringContext {
		return {
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			taskMessenger: this.taskMessenger,
			postStateToWebview: () => this.postStateToWebview(),
			withStateLock: (fn) => this.withStateLock(fn),
			onUserInputAccepted: () => {
				this.agentCommunication?.notifyControl(this.agentAddress)
				this.taskletHost?.notifyUserMessage()
			},
			onCompletionCommitted: () => {
				this.agentCommunication?.discard(this.agentAddress)
				if (this.executionProfile === "goal_coordinator" || this.executionProfile === "goal_followup") {
					this.taskletHost?.closeAdmissionIfIdle()
				}
			},
			getCompletionBlocker: () => {
				if (this.agentCommunicationClosed || this.taskState.abort || this.taskState.cancellationIntent) return "Task is closing; completion cannot be committed."
				if (this.hasPendingChatInput()) return "Completion was superseded by pending user input."
				if (this.agentCommunication?.hasPending(this.agentAddress)) return "Completion was superseded by queued agent mail."
				return this.taskletHost?.getCompletionBlocker()
			},
		}
	}

	private get promptArtifactsContext(): TaskPromptArtifactsContext {
		return {
			taskId: this.taskId,
			storageAddress: this.storageAddress,
			// Each call gets its own sequence number so a multi-call turn (e.g. the
			// noToolsUsed retry loop) leaves one debug artifact per API request
			// instead of the last request overwriting all earlier ones.
			requestSeq: ++this.promptArtifactSeq,
			cwd: this.cwd,
			writePromptMetadataEnabled: this.workingConfiguration.settings.writePromptMetadataEnabled,
			writePromptMetadataDirectory: this.workingConfiguration.settings.writePromptMetadataDirectory,
		}
	}

	private requestBuilderContext(requestRuntime: TaskRequestRuntime): TaskRequestBuilderContext {
		return {
			taskId: this.taskId,
			storageAddress: this.storageAddress,
			cwd: this.cwd,
			terminalExecutionMode: this.terminalExecutionMode,
			stateManager: this.stateManager,
			messageStateHandler: this.messageStateHandler,
			taskMessenger: this.taskMessenger,
			toolExecutor: this.toolExecutor,
			contextManager: this.contextManager,
			apiConversationManager: this.apiConversationManager,
			diracIgnoreController: this.diracIgnoreController,
			workspaceManager: this.workspaceManager,
			taskState: this.taskState,
			executionProfile: this.executionProfile,
			getPinnedContext: this.getPinnedContext,
			taskletConfiguration: this.taskletConfiguration,
			getTaskletSupervisionContext: () => this.taskletHost?.supervisionSnapshot(),
			writePromptMetadataArtifacts: (params) =>
				writePromptMetadataArtifacts(
					{
						taskId: this.taskId,
						storageAddress: this.storageAddress,
						requestSeq: ++this.promptArtifactSeq,
						cwd: this.cwd,
						writePromptMetadataEnabled: requestRuntime.workingConfiguration.settings.writePromptMetadataEnabled,
						writePromptMetadataDirectory: requestRuntime.workingConfiguration.settings.writePromptMetadataDirectory,
					},
					params,
				),
		}
	}

	private requestOutcomeContext(requestRuntime: TaskRequestRuntime): TaskRequestOutcomeContext {
		return {
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			taskMessenger: this.taskMessenger,
			api: requestRuntime.api,
			taskId: this.taskId,
			mode: requestRuntime.workingConfiguration.settings.mode,
			executionProfile: this.executionProfile,
			checkpointManager: this.checkpointManager,
			postStateToWebview: () => this.postStateToWebview(),
			abortTask: () => this.abortTask(),
			handleContextWindowExceededError: () => this.handleContextWindowExceededError(),
			reinitExistingTaskFromId: () => this.reinitExistingTaskFromId(this.taskId),
			attemptApiRequest: (previousApiReqIndex, lastApiReqIndex, shouldCompact) =>
				this.attemptApiRequest(previousApiReqIndex, lastApiReqIndex, shouldCompact),
			recursivelyMakeDiracRequests: (userContent, includeFileDetails, onUserContentPersisted) =>
				this.recursivelyMakeDiracRequests(userContent, includeFileDetails, onUserContentPersisted),
			handleEmptyAssistantResponse: (params) => this.responseProcessor.handleEmptyAssistantResponse(params),
		}
	}

	private requestLoopContext(requestRuntime: TaskRequestRuntime): TaskRequestLoopContext {
		return {
			...this.requestBuilderContext(requestRuntime),
			...this.requestOutcomeContext(requestRuntime),
			requestRuntime,
			steeringContext: this.steeringContext,
			handleMistakeLimitReached: (userContent) => this.handleMistakeLimitReached(userContent),
			enqueuePreRequestSteeringMessages: () => this.enqueuePreRequestSteeringMessages(),
			resetStreamingState: () => this.resetStreamingState(),
			initializeCheckpoints: (isFirstRequest) => this.initializeCheckpoints(isFirstRequest),
			determineContextCompaction: (previousApiReqIndex) => this.determineContextCompaction(previousApiReqIndex),
			localConversationCompaction: this.localConversationCompaction,
			responseProcessor: this.responseProcessor,
			streamHandler: this.streamHandler,
			modelContextTracker: this.modelContextTracker,
			diffViewProvider: this.diffViewProvider,
			ulid: this.ulid,
			conversationPersistenceHooks: this.conversationPersistenceHooks,
			deliverTaskletEvents: (history) => this.deliverTaskletEvents(history),
			deliverAgentMessages: (history) => this.deliverAgentMessages(history),
		}
	}

	private hasPendingChatInput(): boolean {
		return (
			this.taskState.pendingUserMessage !== undefined ||
			!!this.taskState.pendingUserImages?.length ||
			!!this.taskState.pendingUserFiles?.length
		)
	}

	public canAcceptSteeringMessage(): boolean {
		return canAcceptSteeringMessage(this.steeringContext)
	}

	public submitContextualInput(input: ContextualInput, route: ContextualInputRoute, assertOwner: () => void) {
		return submitContextualInput(
			{
				...this.steeringContext,
				canAcceptSteering: () => this.canAcceptSteeringMessage(),
				submitResponse: (cardId, value) =>
					submitCardResponse({ taskState: this.taskState }, { cardId, value, response: DiracAskResponse.MESSAGE }),
			},
			input,
			route,
			assertOwner,
		)
	}

	public async enqueueSteeringMessage(text: string): Promise<string> {
		return enqueueSteeringMessage(this.steeringContext, text)
	}

	private async deliverAgentMessages(outboundHistory: DiracStorageMessage[]): Promise<void> {
		if (!this.getAgentCommunicationState().accepts_messages) return
		const communication = this.agentCommunication
		if (!communication) return
		const delivery = communication.prepareDelivery(this.agentAddress)
		const notices = communication.prepareJournalDelivery(this.agentAddress, delivery?.remainingBytes)
		if (delivery) {
			await materializeModelBoundInput(this.messageStateHandler, outboundHistory, delivery.content, "agentMessageIds", delivery.acknowledge)
		}
		if (notices) {
			await materializeModelBoundInput(this.messageStateHandler, outboundHistory, notices.content, "journalNotificationIds", notices.acknowledge)
		}
	}

	/** Called only at the existing serial provider-dispatch boundary, never by event arrival. */
	private async deliverTaskletEvents(outboundHistory: DiracStorageMessage[]): Promise<void> {
		const delivery = await this.taskletHost?.prepareEventDelivery()
		if (!delivery) return
		await materializeModelBoundInput(
			this.messageStateHandler,
			outboundHistory,
			delivery.content,
			"taskletEventIds",
			delivery.acknowledge,
		)
	}

	private async claimSteeringMessages(): Promise<SteeringClaim | undefined> {
		return claimSteeringMessages(this.steeringContext)
	}

	private async commitSteeringClaim(claimId: string): Promise<void> {
		return commitSteeringClaim(this.steeringContext, claimId)
	}

	private async settleConsumedSteeringClaim(claim: SteeringClaim): Promise<void> {
		return settleConsumedSteeringClaim(this.steeringContext, claim)
	}

	private async rollbackSteeringClaim(claimId: string): Promise<void> {
		return rollbackSteeringClaim(this.steeringContext, claimId)
	}

	private async appendQueuedSteeringToUserContent(userContent: DiracContent[]): Promise<SteeringClaim | undefined> {
		return appendQueuedSteeringToUserContent(this.steeringContext, userContent)
	}

	private async appendQueuedSteeringToNextApiRequest(outboundHistory: DiracStorageMessage[]): Promise<void> {
		return appendQueuedSteeringToNextApiRequest(this.steeringContext, outboundHistory)
	}

	private async commitAttemptCompletion(
		response: string,
	): Promise<import("./tools/interfaces/IToolEnvironment").CompletionCommitResult> {
		return commitAttemptCompletion(this.steeringContext, response)
	}

	public async setActiveHookExecution(hookExecution: import("./types/HookExecution").HookExecution): Promise<void> {
		return this.hookManager.setActiveHookExecution(hookExecution)
	}

	public async clearActiveHookExecution(runId: string): Promise<void> {
		return this.hookManager.clearActiveHookExecution(runId)
	}

	/** Observe automatic and recovery context compaction for the owning ACP session. */
	public setContextCompactionObserver(observer: () => void): void {
		this.contextCompactionObserver = observer
	}

	private notifyContextCompacted(): void {
		try {
			this.contextCompactionObserver?.()
		} catch (error) {
			Logger.error("Context compaction observer failed", error)
		}
	}

	public async getActiveHookExecution(runId: string): Promise<import("./types/HookExecution").HookExecution | undefined> {
		return this.hookManager.getActiveHookExecution(runId)
	}

	// Core dependencies
	private host: ITaskHost

	// Service handlers
	api: ApiHandler
	terminalManager: ITerminalManager
	private urlContentFetcher: UrlContentFetcher
	browserSession: BrowserSession
	contextManager: ContextManager
	private diffViewProvider: DiffViewProvider
	public checkpointManager?: ICheckpointManager
	private initialCheckpointCommitPromise?: Promise<string | undefined>
	private diracIgnoreController: DiracIgnoreController
	private commandPermissionController: CommandPermissionController
	private toolExecutor: ToolExecutor
	/**
	 * Whether the task is using native tool calls.
	 * This is used to determine how we would format response.
	 * Example: We don't add noToolsUsed response when native tool call is used
	 * because of the expected format from the tool calls is different.
	 */

	private streamHandler: StreamResponseHandler

	private terminalExecutionMode: "vscodeTerminal" | "backgroundExec"

	// Metadata tracking
	private fileContextTracker: FileContextTracker
	private modelContextTracker: ModelContextTracker
	private environmentContextTracker: EnvironmentContextTracker
	private environmentManager: EnvironmentManager
	private contextLoader: ContextLoader
	private taskMessenger: TaskMessenger
	private hookManager: HookManager
	private lifecycleManager: LifecycleManager
	private apiConversationManager: ApiConversationManager
	private localConversationCompaction: LocalConversationCompaction
	private assistantStreamManager: AssistantStreamManager
	private contextCompactionObserver?: () => void
	private switchToActMode: () => Promise<boolean>
	private enqueuePreRequestSteeringMessages: () => Promise<void>

	private responseProcessor: ResponseProcessor

	// Callbacks
	private updateTaskHistory: (historyItem: HistoryItem) => Promise<HistoryItem[]>
	private postStateToWebview: () => Promise<void>
	private postPresentationToWebview: () => Promise<void>
	private reinitExistingTaskFromId: (taskId: string) => Promise<void>
	private cancelTask: () => Promise<void>

	// Cache service
	private stateManager: StateManager

	// Message and conversation state
	messageStateHandler: MessageStateHandler

	// Workspace manager
	workspaceManager?: WorkspaceRootManager

	// Task Locking (Sqlite)
	readonly executionProfile: TaskExecutionProfile
	private readonly getPinnedContext: () => Promise<string | undefined>
	private readonly taskletConfiguration?: TaskletConfiguration
	private readonly ownerBindings?: TaskletExecutionBindings
	private inheritedParentConfiguration?: TaskWorkingConfiguration

	// Command executor for running shell commands (extracted from executeCommandTool)
	private commandExecutor!: CommandExecutor

	constructor(params: TaskParams) {
		const {
			controller,
			updateTaskHistory,
			postStateToWebview,
			postPresentationToWebview,
			reinitExistingTaskFromId,
			cancelTask,
			shellIntegrationTimeout,
			terminalReuseEnabled,
			terminalOutputLineLimit,
			defaultTerminalProfile,
			vscodeTerminalExecutionMode,
			cwd,
			stateManager,
			workingConfiguration,
			workspaceManager,
			task,
			images,
			files,
			historyItem,
			taskId,
			conversationUlid,
			releaseTaskLock,
			updateBackgroundCommandState,
		} = params

		this.taskInitializationStartTime = performance.now()
		this.taskState = new TaskState()
		this.taskState.pinnedContext = params.pinnedContext
		this.executionProfile = params.executionProfile ?? "standalone"
		this.getPinnedContext = params.getPinnedContext ?? (() => Promise.resolve(params.pinnedContext))
		this.taskletConfiguration = params.tasklet?.configuration
		if (this.taskletConfiguration?.sandboxPolicy) freezeSandboxTaskPolicy(this.taskletConfiguration.sandboxPolicy)
		this.ownerBindings = params.tasklet
		this.inheritedParentConfiguration = params.tasklet?.getParentWorkingConfiguration?.()
		if (this.executionProfile !== "standalone" && workingConfiguration.settings.mode !== "act") {
			throw new Error(`${this.executionProfile} Tasks require an Act-mode working configuration`)
		}
		this.contextCompactionObserver = params.onContextCompacted
		this.host = controller
		const contained = params.tasklet
		if ((this.executionProfile === "tasklet") !== !!contained) {
			throw new Error("Tasklet execution requires private owner bindings and the tasklet profile")
		}
		if (contained && (contained.storageAddress.taskletId !== taskId || releaseTaskLock)) {
			throw new Error("Tasklet identity must match its storage address and cannot own a root Task lock")
		}
		this.storageAddress = Object.freeze(contained ? { ...contained.storageAddress } : { kind: "task", taskId })
		const rootTaskId = contained?.storageAddress.rootTaskId ?? taskId
		if (contained?.commandCapabilities) {
			this.commandCapabilities = contained.commandCapabilities
		} else {
			this.ownedCommandCapabilities = new TaskCommandCapabilities(
				() => loadTaskCommandCapabilities(rootTaskId),
				(snapshot) => saveTaskCommandCapabilities(rootTaskId, snapshot),
			)
			this.commandCapabilities = this.ownedCommandCapabilities
		}
		getTaskDirectoryPath(this.storageAddress)
		this.updateTaskHistory = contained ? async () => [] : updateTaskHistory
		this.postStateToWebview = contained ? contained.postStateToOwner : postStateToWebview
		this.postPresentationToWebview = contained
			? (contained.postPresentationToOwner ?? contained.postStateToOwner)
			: (postPresentationToWebview ?? postStateToWebview)
		this.reinitExistingTaskFromId = contained
			? async () => {
				throw new Error("Tasklets are reconstructed only by their owner")
			}
			: reinitExistingTaskFromId
		this.cancelTask = contained ? () => this.abortTask() : cancelTask
		this.stateManager = stateManager
		this.workingConfiguration = workingConfiguration
		this.workspaceManager = workspaceManager
		this.cwd = cwd
		this.taskId = taskId
		this.releaseTaskLock = releaseTaskLock
		this.terminalExecutionMode = vscodeTerminalExecutionMode || "vscodeTerminal"
		this.switchToActMode = contained
			? async () => {
				throw new Error("Tasklets cannot switch execution mode")
			}
			: (params.switchToActMode ?? (() => this.host.toggleActModeForYoloMode()))
		this.enqueuePreRequestSteeringMessages = params.enqueuePreRequestSteeringMessages ?? (async () => undefined)
		this.conversationPersistenceHooks = params.conversationPersistenceHooks

		this.taskState.pendingModeNotice = { mode: workingConfiguration.settings.mode }

		// Initialize ULID and task state from history or new task params
		if (historyItem) {
			this.ulid = historyItem.ulid ?? ulid()
			this.taskIsFavorited = historyItem.isFavorited
			this.taskState.conversationHistoryDeletedRange = historyItem.conversationHistoryDeletedRange
			if (historyItem.checkpointManagerErrorMessage) {
				this.taskState.checkpointManagerErrorMessage = historyItem.checkpointManagerErrorMessage
			}
		} else if (task || images || files) {
			this.ulid = conversationUlid ?? ulid()
		} else {
			throw new Error("Either historyItem or task/images must be provided")
		}

		this.messageStateHandler = new MessageStateHandler({
			taskId: this.taskId,
			storageAddress: this.storageAddress,
			ulid: this.ulid,
			taskState: this.taskState,
			taskIsFavorited: this.taskIsFavorited,
			updateTaskHistory: this.updateTaskHistory,
			cwdOnTaskInitialization: this.cwd,
			workspaceRootPath: this.workspaceManager?.getPrimaryRoot()?.path,
		})

		if (contained?.usage) {
			const { utility } = contained.usage
			this.taskState.utilityPermissionInputTokens = utility.tokensIn
			this.taskState.utilityPermissionOutputTokens = utility.tokensOut
			this.taskState.utilityPermissionCacheWriteTokens = utility.cacheWrites ?? 0
			this.taskState.utilityPermissionCacheReadTokens = utility.cacheReads ?? 0
			this.taskState.utilityPermissionCost = utility.cost
			this.taskState.utilityModelReasoningTokens = utility.reasoningTokens
			const availability = taskletUsageAvailability(utility)
			this.taskState.utilityModelUsageObserved = utility.usageObserved !== false
			this.taskState.utilityModelReasoningAvailable = availability.reasoningTokens
			this.taskState.utilityModelCacheWriteAvailable = availability.cacheWrites
			this.taskState.utilityModelCacheReadAvailable = availability.cacheReads
			this.taskState.utilityModelCostAvailable = availability.cost
		}
		const recordOwnerUsage = contained?.recordUsage
		const restoredPrimary = contained?.usage?.primary ? structuredClone(contained.usage.primary) : undefined
		let restoredMessageIds: Set<string> | undefined
		const newPrimaryUsage = new Map<string, TaskletUsageSnapshot["primary"]>()
		const recordUsage = recordOwnerUsage
			? (change?: DiracMessageChange) => {
				const snapshot = this.getUsageSnapshot()
				if (restoredPrimary && !restoredMessageIds) {
					// Utility can report before history restoration. The durable primary
					// snapshot remains authoritative until the actual restored prefix arrives.
					if (change?.type !== "set") {
						snapshot.primary = structuredClone(restoredPrimary)
						recordOwnerUsage(snapshot)
						return
					}
					restoredMessageIds = new Set(change.messages.map((message) => message.id))
					const fields = ["tokensIn", "tokensOut", "cacheWrites", "cacheReads", "cost", "reasoningTokens"] as const
					const transcriptAhead = fields.some((key) => (snapshot.primary[key] ?? 0) > (restoredPrimary[key] ?? 0))
					// A transcript ahead of its usage record contains additional historical
					// spend; only that case may further constrain the durable prefix knowledge.
					if (transcriptAhead) {
						const combined = taskletUsageTotal({ primary: restoredPrimary, utility: snapshot.primary })
						restoredPrimary.usageObserved = combined.usageObserved
						restoredPrimary.usageAvailability = combined.usageAvailability
					}
					for (const key of [
						"tokensIn",
						"tokensOut",
						"cacheWrites",
						"cacheReads",
						"cost",
						"reasoningTokens",
					] as const) {
						if (snapshot.primary[key] !== undefined)
							restoredPrimary[key] = Math.max(restoredPrimary[key] ?? 0, snapshot.primary[key]!)
					}
				}
				if (restoredPrimary && restoredMessageIds) {
					for (const message of this.messageStateHandler.getDiracMessages()) {
						if (restoredMessageIds.has(message.id) || message.content.type !== "api_status") continue
						// Checkpoint summaries duplicate already observed requests (including
						// the restored prefix); they are not new usage sources. Retry archives
						// update an existing request and remain part of that request's lifetime.
						if (message.content.status.deletedMetrics && !newPrimaryUsage.has(message.id)) continue
						const metrics = getApiMetrics([message])
						newPrimaryUsage.set(message.id, {
							tokensIn: metrics.totalTokensIn,
							tokensOut: metrics.totalTokensOut,
							cacheWrites: metrics.totalCacheWrites,
							cacheReads: metrics.totalCacheReads,
							cost: metrics.totalCost,
							reasoningTokens: metrics.totalReasoningTokens,
							...getApiUsageKnowledge([message]),
						})
					}
					for (const key of [
						"tokensIn",
						"tokensOut",
						"cacheWrites",
						"cacheReads",
						"cost",
						"reasoningTokens",
					] as const) {
						const incurred = [...newPrimaryUsage.values()].reduce(
							(total, usage) => total + (usage[key] ?? 0),
							restoredPrimary[key] ?? 0,
						)
						if (incurred || restoredPrimary[key] !== undefined || snapshot.primary[key] !== undefined) {
							snapshot.primary[key] = Math.max(snapshot.primary[key] ?? 0, incurred)
						}
					}
					const sources = [restoredPrimary, ...newPrimaryUsage.values()].filter(
						(source) => source.usageObserved !== false,
					)
					const knowledge = sources.map(taskletUsageAvailability)
					snapshot.primary.usageObserved = sources.length > 0
					snapshot.primary.usageAvailability = {
						inputTokens: knowledge.every((source) => source.inputTokens),
						outputTokens: knowledge.every((source) => source.outputTokens),
						reasoningTokens: knowledge.every((source) => source.reasoningTokens),
						cacheWrites: knowledge.every((source) => source.cacheWrites),
						cacheReads: knowledge.every((source) => source.cacheReads),
						cost: knowledge.every((source) => source.cost),
					}
				}
				recordOwnerUsage(snapshot)
			}
			: undefined
		if (recordUsage) this.messageStateHandler.on("diracMessagesChanged", recordUsage)

		this.taskMessenger = new TaskMessenger({
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			setActiveHookExecution: this.setActiveHookExecution.bind(this),
			clearActiveHookExecution: this.clearActiveHookExecution.bind(this),
			postStateToWebview: this.postStateToWebview,
			postPresentationToWebview: this.postPresentationToWebview,
			counterparty: contained?.counterparty,
			getWorkingConfiguration: () => this.activeRequestRuntime?.workingConfiguration ?? this.workingConfiguration,
			getRequestRuntime: () => this.activeRequestRuntime,
			taskId: this.taskId,
			getCurrentProviderInfo: this.getCurrentProviderInfo.bind(this),
		})

		this.assistantStreamManager = new AssistantStreamManager(this.taskMessenger)

		this.hookManager = new HookManager({
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			getWorkingConfiguration: () => this.activeRequestRuntime?.workingConfiguration ?? this.workingConfiguration,
			getRequestRuntime: () => this.activeRequestRuntime,
			taskId: this.taskId,
			taskMessenger: this.taskMessenger,
			postStateToWebview: this.postStateToWebview,
			cancelTask: this.cancelTask,
			withStateLock: this.withStateLock.bind(this),
			shouldRunBackgroundCheck: () => this.commandExecutor.hasActiveBackgroundCommand(),
		})

		this.diracIgnoreController = new DiracIgnoreController(cwd)
		this.diracIgnoreController.yoloMode = !!workingConfiguration.settings.yoloModeToggled

		this.commandPermissionController = new CommandPermissionController()
		const commandApprovals = contained?.commandApprovals ?? new TaskletCommandApprovals(
			undefined,
			(command) => this.commandPermissionController.getCommandRestrictionContext(command),
			() => this.taskState.abortSignal.throwIfAborted(),
		)

		// Determine terminal execution mode and create appropriate terminal manager
		// When backgroundExec mode is selected, use StandaloneTerminalManager for hidden execution
		// Otherwise, use the HostProvider's terminal manager (VSCode terminal in VSCode, standalone in CLI)
		if (this.terminalExecutionMode === "backgroundExec") {
			// Import StandaloneTerminalManager for background execution
			this.terminalManager = new StandaloneTerminalManager()
			Logger.info(`[Task ${taskId}] Using StandaloneTerminalManager for backgroundExec mode`)
		} else {
			// Use the host-provided terminal manager (VSCode terminal in VSCode environment)
			this.terminalManager = HostProvider.get().createTerminalManager()
			Logger.info(`[Task ${taskId}] Using HostProvider terminal manager for vscodeTerminal mode`)
		}
		this.terminalManager.setShellIntegrationTimeout(shellIntegrationTimeout)
		this.terminalManager.setTerminalReuseEnabled(terminalReuseEnabled ?? true)
		this.terminalManager.setTerminalOutputLineLimit(terminalOutputLineLimit)
		this.terminalManager.setDefaultTerminalProfile(defaultTerminalProfile)

		this.urlContentFetcher = new UrlContentFetcher(
			() => (this.activeRequestRuntime?.workingConfiguration ?? this.workingConfiguration).settings.browserSettings,
		)
		this.browserSession = new BrowserSession(
			() => (this.activeRequestRuntime?.workingConfiguration ?? this.workingConfiguration).settings.browserSettings,
		)
		this.contextManager = new ContextManager()
		this.streamHandler = new StreamResponseHandler()

		// Prefer the host's DiffViewProvider if available, as it handles both background
		// and interactive edits. Fall back to FileEditProvider for headless environments.
		const hostDiffViewProvider = HostProvider.get().createDiffViewProvider()
		this.diffViewProvider = hostDiffViewProvider || new FileEditProvider()

		// Tool context owns restoration of conversation-scoped anchor state. Reconstructing
		// a Task for the same ULID must not destroy anchors already emitted to the model.
		this.diracContext = new DiracContext(this.storageAddress, this.stateManager, this.ulid)

		// Initialize context trackers
		this.fileContextTracker = new FileContextTracker(stateManager, this.taskId, undefined, this.storageAddress)
		this.modelContextTracker = new ModelContextTracker(this.taskId, this.storageAddress)
		this.environmentContextTracker = new EnvironmentContextTracker(this.taskId, this.storageAddress)

		// Check for multiroot workspace and warn about checkpoints
		const isMultiRootWorkspace = this.workspaceManager && this.workspaceManager.getRoots().length > 1
		const checkpointsEnabled = workingConfiguration.settings.enableCheckpointsSetting

		if (isMultiRootWorkspace && checkpointsEnabled) {
			// Set checkpoint manager error message to display warning in TaskHeader
			this.taskState.checkpointManagerErrorMessage = "Checkpoints are not currently supported in multi-root workspaces."
		}

		// Initialize checkpoint manager based on workspace configuration
		if (!isMultiRootWorkspace) {
			try {
				this.checkpointManager = buildCheckpointManager({
					taskId: this.taskId,
					storageAddress: this.storageAddress,
					messageStateHandler: this.messageStateHandler,
					fileContextTracker: this.fileContextTracker,
					diffViewProvider: this.diffViewProvider,
					taskState: this.taskState,
					workspaceManager: this.workspaceManager,
					updateTaskHistory: this.updateTaskHistory,
					taskMessenger: this.taskMessenger,
					cancelTask: this.cancelTask,
					postStateToWebview: this.postStateToWebview,
					initialConversationHistoryDeletedRange: this.taskState.conversationHistoryDeletedRange,
					initialCheckpointManagerErrorMessage: this.taskState.checkpointManagerErrorMessage,
					enableCheckpoints: workingConfiguration.settings.enableCheckpointsSetting,
					multiRootEnabled: workingConfiguration.executionOptions.multiRootEnabled,
					resetTransientState: this.resetTransientState.bind(this),
				})

				// If multi-root, kick off non-blocking initialization
				// Unreachable for now, leaving in for future multi-root checkpoint support
				if (
					shouldUseMultiRoot({
						workspaceManager: this.workspaceManager,
						enableCheckpoints: workingConfiguration.settings.enableCheckpointsSetting,
						multiRootEnabled: workingConfiguration.executionOptions.multiRootEnabled,
					})
				) {
					this.checkpointManager.initialize?.().catch((error: Error) => {
						Logger.error("Failed to initialize multi-root checkpoint manager:", error)
						this.taskState.checkpointManagerErrorMessage = error?.message || String(error)
					})
				}
			} catch (error) {
				Logger.error("Failed to initialize checkpoint manager:", error)
				if (workingConfiguration.settings.enableCheckpointsSetting) {
					const errorMessage = getErrorMessage(error, "Unknown error")
					HostProvider.window.showMessage({
						type: ShowMessageType.ERROR,
						message: `Failed to initialize checkpoint manager: ${errorMessage}`,
					})
				}
			}
		}

		// Prepare effective API configuration
		const apiConfiguration = workingConfiguration.apiConfiguration as ApiConfiguration
		const effectiveApiConfiguration: ApiConfiguration = {
			...apiConfiguration,
			ulid: this.ulid,
			onRetryAttempt: async (attempt: number, maxRetries: number, delay: number, error: any) => {
				await this.taskMessenger.upsertApiStatus({
					id: this.messageStateHandler.getLatestApiStatusMessage()?.id,
					retryStatus: {
						attempt,
						maxAttempts: maxRetries,
						delaySec: Math.round(delay / 1000),
						errorSnippet: error?.message ? `${String(error.message).substring(0, 50)}...` : undefined,
					},
				})
			},
		}
		const mode = workingConfiguration.settings.mode
		const currentProvider = mode === "plan" ? apiConfiguration.planModeApiProvider : apiConfiguration.actModeApiProvider

		// Now that ulid is initialized, we can build the API handler
		this.api = this.createApiHandlerForRuntime(effectiveApiConfiguration, mode)

		// Update taskMessenger and hookManager with the initialized api
		this.taskMessenger.setApi(this.api)
		this.hookManager.setApi(this.api)
		this.hookManager.setUlid(this.ulid)

		// Set ulid on browserSession for telemetry tracking
		this.browserSession.setUlid(this.ulid)

		// initialize telemetry
		// Extract domain of the provider endpoint if using OpenAI Compatible provider
		let openAiCompatibleDomain: string | undefined
		if (currentProvider === "openai" && apiConfiguration.openAiBaseUrl) {
			openAiCompatibleDomain = extractProviderDomainFromUrl(apiConfiguration.openAiBaseUrl)
		}

		if (historyItem) {
			// Open task from history
			telemetryService.captureTaskRestarted(this.ulid, currentProvider, openAiCompatibleDomain)
		} else {
			// New task started
			telemetryService.captureTaskCreated(this.ulid, currentProvider, openAiCompatibleDomain)
		}

		// Initialize command executor with config and callbacks
		const commandExecutorConfig: FullCommandExecutorConfig = {
			cwd: this.cwd,
			terminalExecutionMode: this.terminalExecutionMode,
			terminalManager: this.terminalManager,
			taskId: this.taskId,
			ulid: this.ulid,
		}

		const commandExecutorCallbacks: CommandExecutorCallbacks = {
			taskMessenger: this.taskMessenger,
			updateBackgroundCommandState: (isRunning: boolean) =>
				(contained
					? contained.updateBackgroundCommandState
					: (updateBackgroundCommandState ?? this.host.updateBackgroundCommandState.bind(this.host)))(
						isRunning,
						this.taskId,
					),
			updateDiracMessage: async (index: number, updates: Partial<import("@shared/ExtensionMessage").DiracMessage>) => {
				await this.messageStateHandler.updateDiracMessage(index, updates)
				await this.postStateToWebview()
			},
			getDiracMessages: () => this.messageStateHandler.getDiracMessages(),
			addToUserMessageContent: (content: { type: string; text: string }) => {
				// Cast to DiracTextContentBlock which is compatible with DiracContent
				this.taskState.userMessageContent.push({ type: "text", text: content.text } as DiracTextContentBlock)
			},
			getEnvironmentVariables: (cwd: string) => HostProvider.get().getEnvironmentVariables(cwd),
		}

		this.commandExecutor = new CommandExecutor(commandExecutorConfig, commandExecutorCallbacks)

		this.toolExecutor = new ToolExecutor(
			this.taskState,
			this.messageStateHandler,
			this.api,
			this.urlContentFetcher,
			this.browserSession,
			(browserSession) => {
				this.lifecycleManager.setBrowserSession(browserSession)
				this.browserSession = browserSession
			},
			this.diffViewProvider,
			this.fileContextTracker,
			this.diracIgnoreController,
			this.commandPermissionController,
			this.contextManager,
			this.taskMessenger,
			this.stateManager,
			cwd,
			this.taskId,
			this.ulid,
			this.terminalExecutionMode,
			this.workspaceManager,
			workingConfiguration.executionOptions.multiRootEnabled,
			() => this.workingConfiguration,
			(requestConfiguration, toolName, mutation) =>
				this.withMutationAuthorization(requestConfiguration, toolName, mutation),
			(transition) => this.mutationGate.transitionFromMutation(transition),
			(completion) => {
				this.mutationGate.retainMutationUntil(completion)
				this.ownerBindings?.retainMutationUntil(completion)
			},
			this.commitEnabledToolToggles.bind(this),
			this.saveCheckpointCallback.bind(this),
			this.commitAttemptCompletion.bind(this),
			this.executeCommandTool.bind(this),
			this.cancelBackgroundCommand.bind(this),
			() => this.checkpointManager?.doesLatestTaskCompletionHaveNewChanges() ?? Promise.resolve(false),
			this.switchToActModeCallback.bind(this),
			this.cancelTask,
			this.postStateToWebview.bind(this),
			this.setActiveHookExecution.bind(this),
			this.clearActiveHookExecution.bind(this),
			this.getActiveHookExecution.bind(this),
			this.runUserPromptSubmitHook.bind(this),
			this.diracContext,
			this.resetTransientState.bind(this),
			this.notifyContextCompacted.bind(this),
			this.executionProfile,
			params.toolEnvironmentFactory ?? new SurfaceToolEnvironmentFactory(),
			params.toolSelectionPolicy,
			this.storageAddress,
			() => {
				const host = this.taskletHost
				if (!host) return undefined
				return {
					sandboxCatalog: () => sandboxTaskPolicyCatalog(this.stateManager.getSystemDefaultSettingsKey("sandboxSettings")),
					start: (input) => host.start(input),
					resume: (id, message) => host.resume(id, message),
					list: (query) => host.listSummaries(query),
					inspect: (id, query) => host.query(id, query),
					message: (items) => host.message(items),
					interrupt: async (id, reason) => summarizeTasklet(await host.interrupt(id, reason)),
					sleep: (options) => host.sleep(options, this.taskState.abortSignal),
				}
			},
			recordUsage,
			contained?.getParentWorkingConfiguration,
			() => this.agentCommunication?.forAgent(this.agentAddress),
			() => this.executionProfile === "tasklet" ? this.agentCommunication?.forWaiter(this.agentAddress, {
				signal: this.taskState.abortSignal,
				hasPendingInteraction: () => this.ownerBindings?.hasPendingInteraction?.() ?? this.taskState.lastWaitingCardId !== undefined,
				hasPendingGuidance: () => this.taskState.steeringMessages.some((message) => message.deliveryState === SteeringDeliveryState.QUEUED),
			}) : undefined,
			() => (this.ownerBindings?.sharedJournal ?? this.taskletHost?.sharedJournal)?.forAgent(this.agentAddress),
			contained?.getPermissionCommandController,
			() => {
				const approvals = commandApprovals
				return {
					authorize: (requests, approve) => {
						this.taskState.abortSignal.throwIfAborted()
						return approvals.authorize(requests, async (missing) => {
							this.taskState.abortSignal.throwIfAborted()
							const approved = await approve(missing)
							this.taskState.abortSignal.throwIfAborted()
							return approved
						})
					},
					assertCurrent: (requests) => {
						this.taskState.abortSignal.throwIfAborted()
						approvals.assertCurrent(requests)
					},
				}
			},
			() => this.captureCommandSandbox(),
			this.taskletConfiguration?.name,
			() => this.commandCapabilities,
		)
		this.environmentManager = new EnvironmentManager({
			cwd: this.cwd,
			terminalManager: this.terminalManager,
			taskState: this.taskState,
			fileContextTracker: this.fileContextTracker,
			api: this.api,
			messageStateHandler: this.messageStateHandler,
			getWorkingConfiguration: () => this.workingConfiguration,
			workspaceManager: this.workspaceManager,
			getRequestRuntime: () => this.activeRequestRuntime,
			diracIgnoreController: this.diracIgnoreController,
		})

		this.contextLoader = new ContextLoader({
			executionProfile: this.executionProfile,
			ulid: getTaskScopedStateKey(this.ulid, this.storageAddress),
			stateManager: this.stateManager,
			getRequestRuntime: () => {
				if (!this.activeRequestRuntime) throw new Error("Context loading requires an active request runtime")
				return this.activeRequestRuntime
			},
			cwd: this.cwd,
			urlContentFetcher: this.urlContentFetcher,
			fileContextTracker: this.fileContextTracker,
			workspaceManager: this.workspaceManager,
			diracIgnoreController: this.diracIgnoreController,
			taskState: this.taskState,
			getCurrentProviderInfo: this.getCurrentProviderInfo.bind(this),
			extensionPath: HostProvider.get().extensionFsPath,
			sourceDir: getExtensionSourceDir(),
			getEnvironmentDetails: this.getEnvironmentDetails.bind(this),
			isTextCondensationAvailable: (template) =>
				isUtilityTextCondensationAvailable(
					{
						utilityModelEnabled: this.workingConfiguration.settings.utilityModelEnabled,
						utilityModelUseCondense: this.workingConfiguration.settings.utilityModelUseCondense,
						utilityModelSelection: this.workingConfiguration.settings.utilityModelSelection,
					},
					template,
					createDefaultTextCondensationTemplateRegistry(),
				),
			commandPermissionController: this.commandPermissionController,
			postStateToWebview: () => this.postStateToWebview(),
		})

		this.lifecycleManager = new LifecycleManager({
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			getWorkingConfiguration: () => this.activeRequestRuntime?.workingConfiguration ?? this.workingConfiguration,
			getRequestRuntime: () => this.activeRequestRuntime,
			api: this.api,
			taskId: this.taskId,
			storageAddress: this.storageAddress,
			ulid: this.ulid,
			taskMessenger: this.taskMessenger,
			postStateToWebview: this.postStateToWebview,
			cancelTask: this.cancelTask,
			checkpointManager: this.checkpointManager,
			diracIgnoreController: this.diracIgnoreController,
			terminalManager: this.terminalManager,
			urlContentFetcher: this.urlContentFetcher,
			browserSession: this.browserSession,
			diffViewProvider: this.diffViewProvider,
			fileContextTracker: this.fileContextTracker,
			contextManager: this.contextManager,
			commandExecutor: this.commandExecutor,
			commandPermissionController: this.commandPermissionController,
			cwd: this.cwd,
			hookManager: this.hookManager,
			initiateTaskLoop: this.initiateTaskLoop.bind(this),
			restoreQueuedSteeringFromTranscript: this.restoreQueuedSteeringFromTranscript.bind(this),
			recordEnvironment: this.environmentContextTracker.recordEnvironment.bind(this.environmentContextTracker),
			time: () => this.environmentContextTracker.recordEnvironment(),
		})

		this.localConversationCompaction = new LocalConversationCompaction({
			taskId: this.taskId,
			storageAddress: this.storageAddress,
			ulid: this.ulid,
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			contextManager: this.contextManager,
			getWorkingConfiguration: () => this.activeRequestRuntime?.workingConfiguration ?? this.workingConfiguration,
			taskMessenger: this.taskMessenger,
			getApi: () => this.activeRequestRuntime?.api ?? this.api,
			postStateToWebview: this.postStateToWebview,
			cancelTask: this.cancelTask,
			setActiveHookExecution: this.hookManager.setActiveHookExecution.bind(this.hookManager),
			clearActiveHookExecution: this.hookManager.clearActiveHookExecution.bind(this.hookManager),
			onContextCompacted: this.notifyContextCompacted.bind(this),
			onUtilityUsageRecorded: recordUsage,
		})

		this.apiConversationManager = new ApiConversationManager({
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			api: this.api,
			contextManager: this.contextManager,
			getWorkingConfiguration: () => this.workingConfiguration,
			getRequestRuntime: () => this.activeRequestRuntime,
			taskId: this.taskId,
			storageAddress: this.storageAddress,
			ulid: this.ulid,
			cwd: this.cwd,
			taskMessenger: this.taskMessenger,
			postStateToWebview: this.postStateToWebview,
			diffViewProvider: this.diffViewProvider,
			toolExecutor: this.toolExecutor,
			streamHandler: this.streamHandler,
			withStateLock: this.withStateLock.bind(this),
			loadContext: this.loadContext.bind(this),
			activateSkill: (skillId) => activateTaskSkill(this.storageAddress, this.taskState, skillId),
			getCurrentProviderInfo: this.getCurrentProviderInfo.bind(this),
			getEnvironmentDetails: this.getEnvironmentDetails.bind(this),
			getPinnedContext: () => this.taskState.pinnedContext,
			writePromptMetadataArtifacts: (params) => writePromptMetadataArtifacts(this.promptArtifactsContext, params),
			handleHookCancellation: this.hookManager.handleHookCancellation.bind(this.hookManager),
			setActiveHookExecution: this.hookManager.setActiveHookExecution.bind(this.hookManager),
			clearActiveHookExecution: this.hookManager.clearActiveHookExecution.bind(this.hookManager),
			taskInitializationStartTime: this.taskInitializationStartTime,
			cancelTask: this.cancelTask,
			runUserPromptSubmitHook: this.runUserPromptSubmitHook.bind(this),
			onContextCompacted: this.notifyContextCompacted.bind(this),
			runLocalConversationCompaction: (source) => this.localConversationCompaction.run({ source }),
		})

		this.responseProcessor = new ResponseProcessor({
			taskState: this.taskState,
			messageStateHandler: this.messageStateHandler,
			api: this.api,
			taskId: this.taskId,
			ulid: this.ulid,
			taskMessenger: this.taskMessenger,
			postStateToWebview: this.postStateToWebview,
			diffViewProvider: this.diffViewProvider,
			streamHandler: this.streamHandler,
			withStateLock: this.withStateLock.bind(this),
			getCurrentProviderInfo: this.getCurrentProviderInfo.bind(this),
			getApiRequestIdSafe: this.getApiRequestIdSafe.bind(this),
			toolExecutor: this.toolExecutor,
			assistantStreamManager: this.assistantStreamManager,
		})

		if (
			this.executionProfile === "standalone" ||
			this.executionProfile === "goal_coordinator" ||
			this.executionProfile === "goal_followup"
		) {
			const root = this
			this.taskletHost = new TaskletHost(
				{
					taskId: this.taskId,
					executionProfile: this.executionProfile,
					getAgentCommunicationState: () => this.getAgentCommunicationState(),
					getPermissionCommandController: () => this.commandPermissionController,
					commandCapabilities: this.commandCapabilities,
					recordTaskletUsage: async (id, usage) => {
						await this.messageStateHandler.upsertTaskletUsage(id, taskletUsageTotal(usage))
						void this.postPresentationToWebview().catch((error) =>
							Logger.error("Tasklet usage publication failed:", error),
						)
					},
					postTaskletActivity: () => this.postPresentationToWebview(),
					publishCommunicationCard: (actor, card) => this.taskMessenger.upsertCommunicationCard(actor, card),
					authorizePermission: (request, signal) => this.toolExecutor.authorizeTaskletPermission(request, signal),
					retainMutationUntil: (completion) => this.mutationGate.retainMutationUntil(completion),
					assertPermissionAllowed: (request) => this.toolExecutor.assertTaskletPermissionAllowed(request),
					withMutationAuthorization: (toolName, mutation) =>
						this.withMutationAuthorization(
							this.activeRequestRuntime?.workingConfiguration ?? this.workingConfiguration,
							toolName,
							mutation,
						),
					escalateInteraction: (child, request, signal) => {
						const operation = () => this.taskMessenger.escalateTaskletInteraction(child, request, signal,
							() => this.toolExecutor.authorizeTaskletPermission(request, signal, { staticOnly: true }))
						return params.duringTaskletUserInteraction ? params.duringTaskletUserInteraction(operation) : operation()
					},
					hasPendingUserInput: () =>
						this.taskState.steeringMessages.some(
							(message) => message.deliveryState === SteeringDeliveryState.QUEUED,
						) || this.hasPendingChatInput() || this.taskState.pendingModeNotice?.switched === true,
				},
				{
					controller,
					cwd,
					stateManager,
					workspaceManager,
					shellIntegrationTimeout,
					terminalReuseEnabled,
					terminalOutputLineLimit,
					defaultTerminalProfile,
					vscodeTerminalExecutionMode,
					get workingConfiguration() {
						return root.getWorkingConfiguration()
					},
					getParentModel: () => root.api.getModel(),
					get pinnedContext() {
						return root.taskState.pinnedContext
					},
					toolSelectionPolicy: params.toolSelectionPolicy,
					// Goal controls belong only to the coordinator, never to a private child.
					toolEnvironmentFactory: this.executionProfile === "standalone" ? params.toolEnvironmentFactory : undefined,
				},
			)
		}
	}

	/** Read-only task-owned configuration. The value is detached and deeply frozen. */
	public getWorkingConfiguration(): TaskWorkingConfiguration {
		return this.workingConfiguration
	}

	/**
	 * Atomically validate and install one explicit update derived from the current
	 * task configuration. No StateManager defaults are recaptured. When supplied,
	 * `beforeCommit` runs only after the candidate configuration and API handler
	 * have been built successfully, while the task-local transition lock is held.
	 */
	public async applyWorkingConfigurationUpdate(
		patch: TaskWorkingConfigurationPatch | ((current: TaskWorkingConfiguration) => TaskWorkingConfigurationPatch),
		beforeCommit?: (candidate: TaskWorkingConfiguration) => void | Promise<void>,
		modeSwitchContent?: ChatContent,
	): Promise<TaskWorkingConfiguration> {
		return this.mutationGate.withTransition(() =>
			this.withStateLock(async () => {
				const previous = this.workingConfiguration
				const resolvedPatch = typeof patch === "function" ? patch(previous) : patch
				if (this.executionProfile === "tasklet" && resolvedPatch.settings?.mode === "plan") {
					throw new Error("Tasklets always execute in Act mode")
				}
				const candidate = buildTaskWorkingConfigurationUpdate(previous, resolvedPatch)
				validateApiConfiguration(candidate.apiConfiguration as ApiConfiguration, candidate.settings.mode)
				const sameProvider = (previous.settings.mode === "plan" ? previous.apiConfiguration.planModeApiProvider : previous.apiConfiguration.actModeApiProvider) ===
					(candidate.settings.mode === "plan" ? candidate.apiConfiguration.planModeApiProvider : candidate.apiConfiguration.actModeApiProvider)
				const sameConfiguration = JSON.stringify(previous.apiConfiguration) === JSON.stringify(candidate.apiConfiguration)
				const sameModeConfiguration = JSON.stringify(resolveModeConfig(previous.apiConfiguration as ApiConfiguration, previous.settings.mode)) ===
					JSON.stringify(resolveModeConfig(candidate.apiConfiguration as ApiConfiguration, candidate.settings.mode))
				const candidateApi = sameProvider && sameConfiguration && sameModeConfiguration ? this.api : this.createApiHandlerForRuntime(
					candidate.apiConfiguration as ApiConfiguration,
					candidate.settings.mode,
				)

				await beforeCommit?.(candidate)

				if (previous.settings.enableCheckpointsSetting !== candidate.settings.enableCheckpointsSetting) {
					this.checkpointManager?.setEnabled(candidate.settings.enableCheckpointsSetting)
				}

				this.workingConfiguration = candidate
				this.installApiHandler(candidateApi)
				this.applyCommittedModeEffects(previous.settings.mode, candidate.settings.mode, modeSwitchContent)
				this.diracIgnoreController.yoloMode = !!candidate.settings.yoloModeToggled
				if (resolvedPatch.settings && Object.hasOwn(resolvedPatch.settings, "toolToggles")) {
					this.toolExecutor.markToolsDirty("tool_toggles_changed")
				}
				return candidate
			}),
		)
	}

	/** Reuse the configuration transaction without changing an in-flight request or constructor-owned resources. */
	private async inheritParentWorkingConfiguration(): Promise<void> {
		const parent = this.ownerBindings?.getParentWorkingConfiguration?.()
		if (!parent || parent === this.inheritedParentConfiguration) return
		const inherited = taskletWorkingConfiguration(
			parent,
			this.taskletConfiguration,
		)
		// The runtime API configuration owns provider/model fields, not legacy Settings defaults.
		const settings = { ...inherited.settings }
		for (const key of ApiHandlerSettingsKeys) delete settings[key]
		await this.applyWorkingConfigurationUpdate({
			settings: settings as TaskWorkingConfigurationPatch["settings"],
			apiConfiguration: inherited.apiConfiguration as ApiConfiguration,
			workspaceConfiguration: inherited.workspaceConfiguration as TaskWorkingConfigurationPatch["workspaceConfiguration"],
		})
		this.inheritedParentConfiguration = parent
	}

	private async commitEnabledToolToggles(toolIds: readonly string[], finalize?: () => Promise<void>): Promise<void> {
		const enabledToolIds = [...new Set(toolIds)]
		if (enabledToolIds.length === 0) {
			await finalize?.()
			return
		}
		await this.applyWorkingConfigurationUpdate(
			(current) => {
				const toolToggles = { ...current.settings.toolToggles }
				for (const toolId of enabledToolIds) toolToggles[toolId] = true
				return { settings: { toolToggles } }
			},
			async (candidate) => {
				if (this.executionProfile !== "tasklet") {
					this.stateManager.setGlobalState("toolToggles", structuredClone(candidate.settings.toolToggles))
				}
				await finalize?.()
			},
		)
	}

	private withMutationAuthorization<T>(
		requestConfiguration: TaskWorkingConfiguration,
		toolName: DiracToolSpec["id"] | undefined,
		mutation: () => Promise<T>,
	): Promise<T> {
		const mutate = () =>
			this.mutationGate.withMutation(
				() => {
					// Commands have their own permission policy, including in strict Plan.
					// Keep their execution lease without treating every command as a file edit.
					if (toolName !== DiracDefaultTool.EXECUTE_COMMAND) {
						assertTaskMutationAuthorized(requestConfiguration, this.workingConfiguration, toolName)
					}
				},
				mutation,
			)
		return this.ownerBindings ? this.ownerBindings.withMutationAuthorization(toolName, mutate) : mutate()
	}

	/** Construct a model runtime without installing it on the task. */
	public createApiHandlerForRuntime(configuration: ApiConfiguration, mode: Mode): ApiHandler {
		return buildApiHandler(
			{
				...configuration,
				ulid: this.ulid,
				onRetryAttempt: async (attempt: number, maxRetries: number, delay: number, error: any) => {
					await this.taskMessenger.upsertApiStatus({
						id: this.messageStateHandler.getLatestApiStatusMessage()?.id,
						retryStatus: {
							attempt,
							maxAttempts: maxRetries,
							delaySec: Math.round(delay / 1000),
							errorSnippet: error?.message ? `${String(error.message).substring(0, 50)}...` : undefined,
						},
					})
				},
			},
			mode,
		)
	}

	/** Internal propagation of a handler that already matches the committed snapshot. */
	private installApiHandler(api: ApiHandler): void {
		this.api = api
		this.taskMessenger.setApi(api)
		this.hookManager.setApi(api)
		this.toolExecutor.setApi(api)
		this.environmentManager.setApi(api)
		this.lifecycleManager.setApi(api)
		this.apiConversationManager.setApi(api)
		this.responseProcessor.setApi(api)
	}

	private applyCommittedModeEffects(previousMode: Mode, nextMode: Mode, content?: ChatContent): void {
		if (previousMode === nextMode) return
		this.taskState.pendingModeNotice = { mode: nextMode, switched: true }
		this.taskletHost?.notifyUserMessage()
		for (const pending of this.taskState.pendingCardInteractions.values()) {
			if (pending.signal.aborted || pending.response || !pending.modeSwitchResponse) continue
			pending.response = pending.modeSwitchResponse(nextMode, content)
			// Accompanying composer input belongs to one interaction, not every parallel wait.
			content = undefined
		}
	}

	async getEnvironmentDetails(includeFileDetails = false): Promise<string> {
		return this.environmentManager.getEnvironmentDetails(includeFileDetails)
	}

	private async persistApiStopReason(stopReason?: string): Promise<void> {
		const runtime = this.activeRequestRuntime ?? createTaskRequestRuntime(this.workingConfiguration, this.api)
		return persistApiStopReason(this.requestOutcomeContext(runtime), stopReason)
	}

	private async handleMistakeLimitReached(
		userContent: DiracContent[],
	): Promise<{ didEndLoop: boolean; userContent: DiracContent[] }> {
		return handleMistakeLimitReached(
			{
				taskState: this.taskState,
				settings: this.workingConfiguration.settings,
				taskMessenger: this.taskMessenger,
				postStateToWebview: () => this.postStateToWebview(),
			},
			userContent,
		)
	}

	async loadContext(
		userContent: DiracContent[],
		includeFileDetails = false,
		useCompactPrompt = false,
	): Promise<[DiracContent[], string, boolean, SkillMetadata[], boolean, string?, SlashCommandDirectAction[]?]> {
		return this.contextLoader.loadContext(userContent, includeFileDetails, useCompactPrompt)
	}

	// Communicate with webview

	public async resetTransientState(): Promise<void> {
		// Compaction clears visibility caches, but anchors remain part of the same
		// conversation protocol and must survive the transient-context reset.
		await this.diracContext.resetTaskContext()
		this.taskState.consecutiveMistakeCount = 0
		this.taskState.didAttemptCompletion = false
		this.taskState.detachVoiceStream()
		await this.postStateToWebview()
	}

	private async waitForFollowUp(): Promise<DiracContent[] | undefined> {
		return waitForFollowUp({ taskState: this.taskState })
	}

	/** Persist a project-scoped tool permission rule for an ACP “always” decision. */
	public async addPermissionRule(rule: import("@core/permissions/types").ToolPermissionRule): Promise<void> {
		await this.commandPermissionController.addRule(rule)
	}

	/** List project-scoped ACP permission rules. */
	public async listPermissionRules(): Promise<import("@core/permissions/types").ToolPermissionRule[]> {
		return await this.commandPermissionController.listRules()
	}

	/** Delete one project-scoped ACP permission rule. */
	public async deletePermissionRule(rule: import("@core/permissions/types").ToolPermissionRule): Promise<void> {
		await this.commandPermissionController.deleteRule(rule)
	}

	public async submitCardResponse(
		cardId: string,
		response: DiracAskResponse | string,
		text?: string,
		images?: string[],
		files?: string[],
		value?: string,
		commandApprovalChoiceId?: string,
	) {
		await this.withStateLock(async () => {
			if (!cardId && response !== DiracAskResponse.MESSAGE) {
				throw new Error("An exact card ID is required for an interaction decision")
			}
			if (!cardId && response === DiracAskResponse.MESSAGE && this.taskletHost && this.canAcceptSteeringMessage()) {
				// Active roots have no chat interaction card, including just before sleep
				// registration. Preserve input in the existing next-turn slot, not ask state.
				if (text !== undefined)
					this.taskState.pendingUserMessage = [this.taskState.pendingUserMessage, text]
						.filter((part) => part !== undefined)
						.join("\n")
				if (images?.length) this.taskState.pendingUserImages = [...(this.taskState.pendingUserImages ?? []), ...images]
				if (files?.length) this.taskState.pendingUserFiles = [...(this.taskState.pendingUserFiles ?? []), ...files]
				this.taskletHost.notifyUserMessage()
				return
			}
			if (cardId && cardId !== this.taskState.lastWaitingCardId) {
				return submitCardResponse({ taskState: this.taskState }, { cardId, response, text, images, files, value, commandApprovalChoiceId })
			}
			await submitCardResponse({ taskState: this.taskState }, { cardId, response, text, images, files, value, commandApprovalChoiceId })
			this.taskletHost?.notifyUserMessage()
		})
	}

	private async saveCheckpointCallback(isAttemptCompletionMessage?: boolean, completionMessageId?: string): Promise<void> {
		if (isAttemptCompletionMessage) {
			this.taskState.didAttemptCompletion = true
		}
		return this.checkpointManager?.saveCheckpoint(isAttemptCompletionMessage, completionMessageId) ?? Promise.resolve()
	}

	private async switchToActModeCallback(): Promise<boolean> {
		return await this.switchToActMode()
	}

	private async runUserPromptSubmitHook(
		userContent: DiracContent[],
		context: "initial_task" | "resume" | "feedback",
	): Promise<{ cancel?: boolean; wasCancelled?: boolean; contextModification?: string; errorMessage?: string }> {
		return this.hookManager.runUserPromptSubmitHook(userContent, context)
	}

	public async startTask(task?: string, images?: string[], files?: string[]): Promise<TaskRunOutcome> {
		return this.runTaskLifecycle(async () => {
			await this.toolExecutor.refreshToolsForTask()
			return this.lifecycleManager.startTask(task, images, files)
		})
	}

	public restoreQueuedSteeringFromTranscript(): void {
		restoreQueuedSteeringFromTranscript(this.steeringContext)
	}

	public async resumeTaskFromHistory(onRestored?: () => void, options: ResumeTaskOptions = {}): Promise<TaskRunOutcome> {
		return this.runTaskLifecycle(async () => {
			await this.taskletHost?.reconstruct()
			await this.toolExecutor.refreshToolsForTask()
			return this.lifecycleManager.resumeTaskFromHistory(async () => {
				await this.taskletHost?.reconcileRootProjection()
				onRestored?.()
			}, options)
		})
	}

	/** Conversation-lifetime primary usage plus contained Utility counters restored on resumption. */
	private getUsageSnapshot(): TaskletUsageSnapshot {
		const metrics = this.messageStateHandler.getApiUsage()
		const knowledge = getApiUsageKnowledge(this.messageStateHandler.getDiracMessages())
		return {
			primary: {
				tokensIn: metrics.totalTokensIn,
				tokensOut: metrics.totalTokensOut,
				cacheWrites: metrics.totalCacheWrites,
				cacheReads: metrics.totalCacheReads,
				cost: metrics.totalCost,
				reasoningTokens: metrics.totalReasoningTokens,
				...knowledge,
			},
			utility: {
				tokensIn: this.taskState.utilityPermissionInputTokens,
				tokensOut: this.taskState.utilityPermissionOutputTokens,
				cacheWrites: this.taskState.utilityPermissionCacheWriteTokens,
				cacheReads: this.taskState.utilityPermissionCacheReadTokens,
				cost: this.taskState.utilityPermissionCost,
				reasoningTokens: this.taskState.utilityModelReasoningTokens,
				usageObserved: this.taskState.utilityModelUsageObserved,
				usageAvailability: {
					inputTokens: true,
					outputTokens: true,
					reasoningTokens: this.taskState.utilityModelReasoningAvailable,
					cacheWrites: this.taskState.utilityModelCacheWriteAvailable,
					cacheReads: this.taskState.utilityModelCacheReadAvailable,
					cost: this.taskState.utilityModelCostAvailable,
				},
			},
		}
	}

	public markToolsDirty(reason: ToolSnapshotDirtyReason): void {
		this.toolExecutor.markToolsDirty(reason)
	}

	private async initiateTaskLoop(userContent: DiracContent[]): Promise<TaskRunOutcome> {
		let outcome: TaskRunOutcome | undefined
		try {
			let nextUserContent = userContent
			let includeFileDetails = true
			while (!this.taskState.abort) {
				const didEndLoop = await this.recursivelyMakeDiracRequests(nextUserContent, includeFileDetails)
				includeFileDetails = false // we only need file details the first time

				if (!didEndLoop) continue

				// Automatic-condense state survives in-request retries, but not a terminal turn boundary.
				this.taskState.pendingCondenseSource = undefined
				if (this.executionProfile === "standalone" && this.taskState.didAttemptCompletion) {
					const followUp = await this.waitForFollowUp()
					if (followUp) {
						// Contextual follow-ups already have a durable user transcript entry.
						if (followUp.length) {
							await this.taskMessenger.upsertText(
								this.taskState.askResponseText || "",
								false,
								this.taskState.askResponseImages,
								this.taskState.askResponseFiles,
								"user",
							)
						}
						nextUserContent = [...this.taskState.userMessageContent, ...followUp]
						this.taskState.didAttemptCompletion = false
						this.taskState.clearCompletionResponse()
						continue
					}
				}
				break
			}
			outcome = this.taskRunOutcomeFromState()
		} catch (error) {
			outcome = this.taskState.abort
				? this.taskRunOutcomeFromState()
				: { kind: "failed", error: serializeTaskError(error), failedAt: Date.now() }
		}

		try {
			// Flush task history at the end of the task loop (turn boundary).
			await this.messageStateHandler.flushTaskHistory()
		} catch (error) {
			outcome = { kind: "failed", error: serializeTaskError(error), failedAt: Date.now() }
		}

		return outcome
	}

	private async runTaskLifecycle(run: () => Promise<TaskRunOutcome | undefined>): Promise<TaskRunOutcome> {
		// Admission precedes tool refresh and lifecycle initialization, while status is still IDLE.
		this.taskRunAdmitted = true
		let outcome: TaskRunOutcome
		try {
			await this.commandCapabilities.ready()
			outcome = (await run()) ?? this.taskRunOutcomeFromState()
		} catch (error) {
			outcome = { kind: "failed", error: serializeTaskError(error), failedAt: Date.now() }
		}
		this.taskRunAdmitted = false
		return this.settleTaskRun(outcome)
	}

	private taskRunOutcomeFromState(): TaskRunOutcome {
		const intent = this.taskState.cancellationIntent
		if (intent?.kind === "interrupted") {
			return {
				kind: "interrupted",
				reason: intent.reason ?? "Interrupted by Task owner",
				interruptedAt: Date.now(),
			}
		}
		if (intent?.kind === "cancelled" || this.taskState.abort) {
			return { kind: "cancelled", reason: intent?.reason, cancelledAt: Date.now() }
		}
		if (this.taskState.completionResponse !== undefined) {
			return { kind: "completed", response: this.taskState.completionResponse, completedAt: Date.now() }
		}
		if (this.taskState.terminalError) {
			return { kind: "failed", error: this.taskState.terminalError, failedAt: Date.now() }
		}
		return {
			kind: "failed",
			error: serializeTaskError(new Error("Task run ended without a terminal response")),
			failedAt: Date.now(),
		}
	}

	private async settleTaskRun(candidate: TaskRunOutcome): Promise<TaskRunOutcome> {
		this.agentCommunicationClosed = true
		this.agentCommunication?.discard(this.agentAddress)
		let outcome = candidate
		const failures: unknown[] = []
		if (this.executionProfile === "standalone") {
			// Ordinary completion waits for follow-up inside the run. Reaching this boundary
			// means the run actually closed, including provider/startup failures.
			try {
				await this.taskletHost?.shutdown()
			} catch (error) {
				failures.push(error)
			}
		} else {
			try {
				await this.lifecycleManager.finalizeTaskRun()
			} catch (error) {
				failures.push(error)
			}
			try {
				await this.retirePersistence()
			} catch (error) {
				failures.push(error)
			}
		}
		if (failures.length > 0) {
			if (candidate.kind === "failed") {
				failures.unshift(new Error(`${candidate.error.name}: ${candidate.error.message}`))
			}
			outcome = {
				kind: "failed",
				error: serializeTaskError(new AggregateError(failures, "Task termination failed")),
				failedAt: Date.now(),
			}
		}

		return this.withStateLock(() => {
			// settleTaskRun is idempotent: an already-settled outcome wins over the candidate.
			if (this.taskState.runOutcome) return this.taskState.runOutcome
			return this.taskState.settleRunOutcome(outcome)
		})
	}

	private async shouldRunTaskCancelHook(): Promise<boolean> {
		return this.hookManager.shouldRunTaskCancelHook()
	}

	async abortTask(intent: TaskCancellationIntent = { kind: "cancelled" }): Promise<void> {
		this.agentCommunicationClosed = true
		this.agentCommunication?.discard(this.agentAddress)
		await this.withStateLock(() => this.taskState.captureCancellationIntent(intent))
		if (this.taskState.status !== TaskStatus.CANCELLED) {
			this.taskState.status = TaskStatus.CANCELLING
		}

		// Stop both owners before joining either; a child failure cannot skip root cleanup.
		const results = await Promise.allSettled([this.taskletHost?.shutdown(), this.lifecycleManager.abortTask()])
		const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason)
		if (failures.length === 1) throw failures[0]
		if (failures.length) throw new AggregateError(failures, "Root and tasklet abort failed")
	}

	/** Retires this writer before releasing exclusive ownership, once per task instance. */
	async retirePersistence(): Promise<void> {
		this.persistenceRetirementPromise ??= this.retirePersistenceAndReleaseLock()
		await this.persistenceRetirementPromise
	}

	private async retirePersistenceAndReleaseLock(): Promise<void> {
		const failures: unknown[] = []
		try {
			await this.taskletHost?.shutdown()
		} catch (error) {
			failures.push(error)
		}
		try {
			await this.ownedCommandCapabilities?.retirePersistence()
		} catch (error) {
			failures.push(error)
		}
		try {
			await this.messageStateHandler.flushPendingWrites()
		} catch (error) {
			failures.push(error)
		}
		// Even a failed final flush must close writer admission; report the lost persistence.
		try {
			await this.messageStateHandler.retirePersistence()
		} catch (error) {
			failures.push(error)
		}
		// A failed shutdown/retirement is not permission to delete the owned tree.
		if (failures.length === 1) throw failures[0]
		if (failures.length) throw new AggregateError(failures, "Root and tasklet persistence retirement failed")
		await this.releaseTaskLock?.()
	}

	// Tools
	async executeCommandTool(
		command: string,
		timeoutSeconds: number | undefined,
		options?: CommandExecutionOptions,
	): Promise<CommandExecutionResult> {
		const readSandbox = () => this.captureCommandSandbox()
		const sandboxContext = options?.sandboxContext ?? readSandbox()
		return this.commandExecutor.execute(command, timeoutSeconds, {
			...options,
			sandboxContext,
			sandbox: sandboxContext.enabled ? {
				profile: "default", allowUnsandboxedFallback: sandboxContext.allowUnsandboxedFallback,
				context: {
					workspaceRoots: this.workspaceManager?.getRoots().map((root) => root.path) ?? [this.cwd],
					protectedPaths: Object.values(this.stateManager.getStorageDirectories()),
					...(sandboxContext.taskPolicy ? { pathIdentities: sandboxContext.taskPolicy.pathIdentities } : {}),
				},
			} : undefined,
			assertAuthorized: () => {
				this.taskState.abortSignal.throwIfAborted()
				assertSandboxExecutionCurrent(sandboxContext, readSandbox())
				options?.assertAuthorized?.()
			},
		})
	}

	/** Host-only capture shared by approval display and launch authorization. */
	public captureCommandSandbox(): import("@shared/SandboxExecution").SandboxExecutionContext {
		const settings = this.stateManager.getSystemDefaultSettingsKey("sandboxSettings")
		const captured = captureSandboxExecution(settings, this.executionProfile === "tasklet", {
			platform: process.platform,
			temporaryDirectory: tmpdir(),
		})
		const taskPolicy = this.taskletConfiguration?.sandboxPolicy
		if (!taskPolicy) return captured
		const profile = resolveSandboxTaskPolicy(settings, taskPolicy, this.workspaceManager?.getRoots().map((root) => root.path) ?? [this.cwd])
		return Object.freeze({ ...captured, profileId: profile.id, profile, enabled: true, allowUnsandboxedFallback: false, taskPolicy })
	}

	/**
	 * Cancel a background command that is running in the background
	 * @returns true if a command was cancelled, false if no command was running
	 */
	public async cancelBackgroundCommand(): Promise<boolean> {
		return this.commandExecutor.cancelBackgroundCommand()
	}

	public async cancelHookExecution(runId?: string): Promise<boolean> {
		if (runId !== undefined) return this.hookManager.cancelHookExecution(runId)
		const hadActiveHooks = this.taskState.activeHookExecutions.size > 0
		await this.hookManager.cancelAllHookExecutions()
		return hadActiveHooks
	}

	private getCurrentProviderInfo(requestRuntime = this.activeRequestRuntime): ApiProviderInfo {
		const configuration = requestRuntime?.workingConfiguration ?? this.workingConfiguration
		const api = requestRuntime?.api ?? this.api
		const model = api.getModel()
		const mode = configuration.settings.mode
		const apiConfig = configuration.apiConfiguration
		const providerId = (mode === "plan" ? apiConfig.planModeApiProvider : apiConfig.actModeApiProvider) as string
		return {
			model,
			providerId,
			customPrompt: configuration.settings.customPrompt,
			mode,
			supportsNativeWebSearch: api.supportsNativeWebSearch?.() === true,
		}
	}

	private async writePromptMetadataArtifacts(params: {
		systemPrompt: string
		providerInfo: ApiProviderInfo
		tools?: any[]
		fullHistory?: any[]
		deletedRange?: [number, number]
	}): Promise<void> {
		return writePromptMetadataArtifacts(this.promptArtifactsContext, params)
	}

	private getApiRequestIdSafe(): string | undefined {
		const apiLike = this.api as Partial<{
			getLastRequestId: () => string | undefined
			lastGenerationId?: string
		}>
		return apiLike.getLastRequestId?.() ?? apiLike.lastGenerationId
	}

	private async handleContextWindowExceededError(): Promise<void> {
		return this.apiConversationManager.handleContextWindowExceededError()
	}

	private async handleApiRequestError(params: {
		error: unknown
		previousApiReqIndex: number
		lastApiReqIndex: number
		shouldCompact?: boolean
		model: { id: string; info: { contextWindow?: number } }
		providerId: string
		metricsManager: StreamingMetricsManager
	}): Promise<boolean> {
		const runtime = this.activeRequestRuntime ?? createTaskRequestRuntime(this.workingConfiguration, this.api)
		return handleApiRequestError(this.requestOutcomeContext(runtime), params)
	}

	private async resetStreamingState(): Promise<void> {
		this.responseProcessor.resetStreamState()
		this.taskState.assistantMessageContent = []
		this.taskState.resetStreamRead()
		this.taskState.userMessageContent = []
		this.taskState.userMessageContentReady = false
		this.taskState.didRejectTool = false
		this.taskState.didAlreadyUseTool = false
		await this.diffViewProvider.reset()
		this.streamHandler.reset()
		this.taskState.toolUseIdMap.clear()
		this.taskState.detachVoiceStream()
	}

	async *attemptApiRequest(previousApiReqIndex: number, lastApiReqIndex: number, shouldCompact?: boolean): ApiStream {
		const runtime = this.activeRequestRuntime ?? createTaskRequestRuntime(this.workingConfiguration, this.api)
		yield* attemptApiRequest(this.requestLoopContext(runtime), previousApiReqIndex, lastApiReqIndex, shouldCompact)
	}

	async presentAssistantMessage() {
		return this.responseProcessor.presentAssistantMessage()
	}

	async recursivelyMakeDiracRequests(userContent: DiracContent[], includeFileDetails = false, onUserContentPersisted?: () => void): Promise<boolean> {
		await this.inheritParentWorkingConfiguration()
		const runtime = createTaskRequestRuntime(this.workingConfiguration, this.api)
		this.activeRequestRuntime = runtime
		try {
			return await recursivelyMakeDiracRequests(this.requestLoopContext(runtime), userContent, includeFileDetails, onUserContentPersisted)
		} finally {
			if (this.activeRequestRuntime === runtime) this.activeRequestRuntime = undefined
		}
	}

	private async initializeCheckpoints(isFirstRequest: boolean): Promise<void> {
		return this.lifecycleManager.initializeCheckpoints(isFirstRequest)
	}

	private async determineContextCompaction(previousApiReqIndex: number): Promise<boolean> {
		return this.apiConversationManager.determineContextCompaction(previousApiReqIndex)
	}
}

/** Construction data only; foreground callbacks and root lock ownership cannot be inherited. */
export type TaskletTaskOptions = Pick<
	TaskParams,
	| "controller"
	| "cwd"
	| "stateManager"
	| "workingConfiguration"
	| "workspaceManager"
	| "shellIntegrationTimeout"
	| "terminalReuseEnabled"
	| "terminalOutputLineLimit"
	| "defaultTerminalProfile"
	| "vscodeTerminalExecutionMode"
	| "pinnedContext"
	| "toolSelectionPolicy"
	| "toolEnvironmentFactory"
> & { getParentModel?: () => ApiHandlerModel }

export interface TaskletOwner extends Pick<Task, "taskId" | "executionProfile"> {
	getAgentCommunicationState?: () => Pick<AgentRosterEntry, "status" | "accepts_messages">
	getPermissionCommandController?: () => CommandPermissionController
	commandCapabilities?: TaskCommandCapabilitiesCapability
	authorizePermission: ToolExecutor["authorizeTaskletPermission"]
	retainMutationUntil: TaskletExecutionBindings["retainMutationUntil"]
	assertPermissionAllowed: ToolExecutor["assertTaskletPermissionAllowed"]
	withMutationAuthorization: TaskletExecutionBindings["withMutationAuthorization"]
	escalateInteraction: TaskMessenger["escalateTaskletInteraction"]
	hasPendingUserInput: () => boolean
	recordTaskletUsage?: (id: string, usage: TaskletUsageSnapshot) => Promise<void>
	postTaskletActivity?: () => Promise<void>
	publishCommunicationCard?: (actor: string, card: Readonly<Card>) => Promise<void>
}

interface PendingTaskletInteraction {
	record: TaskletInteraction
	cancellation: AbortController
	resolving: boolean
	resolve: (result: TaskletInteractionResult) => void
	retire: () => void
}

interface OwnedTasklet {
	events: TaskletEvent[]
	eventWrites: Promise<void>
	recordWrites: Promise<void>
	usageProjectionError?: Error
	interactions: Map<string, PendingTaskletInteraction>
	interactionsClosed: boolean
	record: TaskletRecord
	task?: Task
	failedTranscript?: TaskletTranscript
	failedPresentationPosition?: { offset: number; generation: number }
	settlement?: Promise<void>
	settling?: boolean
	backgroundCommandRunning: boolean
	outcomePersisted: boolean
	settlementError?: SerializedTaskError
	presentationError?: SerializedTaskError
}

/**
 * One root Task's in-memory child owner, retained through shutdown.
 * Co-located with Task because roots construct hosts and hosts construct contained Tasks;
 * separate classes retain separate ownership without a circular module dependency.
 * Explicit decisions are checked against the owner; communications persist until parent delivery.
 */
export class TaskletHost {
	private readonly publishedCommunicationCards = new Map<string, string>()
	readonly agentCommunication = new AgentCommunication(
		() => this.agentRoster(),
		() => this.sleepWaiter?.check(),
		(id) => this.recordCommunicationWait(id),
		() => ["Dirac", ...this.reservedIds],
	)
	readonly sharedJournal: SharedJournal

	private recordCommunicationWait(id: string): void {
		const child = this.requireChild(id)
		child.events.push({
			id: ulid(), taskletId: id, createdAt: Date.now(),
			communication: { type: "waiting_for_message" },
		})
		this.sleepWaiter?.check()
	}

	private agentRoster(): AgentRosterEntry[] {
		const root = this.owner.getAgentCommunicationState?.() ?? { status: "idle", accepts_messages: false }
		const entries: AgentRosterEntry[] = [{ id: "Dirac", title_preview: "Dirac", ...root, accepts_messages: !this.closing && root.accepts_messages }]
		for (const id of this.reservedIds) {
			const child = this.children.get(id)
			const record = this.starting.get(id)?.record ?? child?.record
			if (!record) continue
			const starting = this.starting.has(id) && !child?.task
			const state = child?.task?.getAgentCommunicationState()
			entries.push({
				id,
				title_preview: record.title.slice(0, 80),
				status: starting ? "starting" : child?.settling && !child.outcomePersisted ? "settling" : record.outcome?.kind ?? state?.status ?? "reconstructed",
				accepts_messages: !this.closing && !child?.settling && (starting || (!record.outcome && state?.accepts_messages === true)),
			})
		}
		return entries
	}
	readonly observationSourceId = `live:${ulid()}`
	private publishedActiveCount = 0
	private readonly children = new Map<string, OwnedTasklet>()
	// Includes failed initial writes: an allocated identity is never reused by this owner.
	private readonly reservedIds = new Set<string>()
	private readonly rootTaskId: string
	private readonly starting = new Map<string, { record: TaskletRecord; acceptance: Promise<TaskletRecord> }>()
	private closing = false
	private shutdownPromise?: Promise<void>
	private reconstruction?: Promise<void>
	private usageProjectionReady = true
	private communicationProjectionReady = true
	private readonly resolutions = new Set<Promise<TaskletResolution>>()
	private readonly messages = new Set<Promise<TaskletMessageResult[]>>()
	private readonly interactionCleanupFailures: TaskletEscalationCleanupError[] = []
	private sleepWaiter?: { check: () => void; finish: (result: TaskletWakeResult) => void }

	constructor(
		private readonly owner: TaskletOwner,
		private readonly options: TaskletTaskOptions,
		// Constructor substitution is only a controlled-execution test seam, not a factory service.
		private readonly TaskConstructor: typeof Task = Task,
	) {
		if (
			owner.executionProfile !== "standalone" &&
			owner.executionProfile !== "goal_coordinator" &&
			owner.executionProfile !== "goal_followup"
		) {
			throw new Error("Only root Tasks may own tasklets")
		}
		this.sharedJournal = new SharedJournal(getTaskDirectoryPath(owner.taskId), {
			assertActive: (author) => { this.agentCommunication.snapshotRecipients(author) },
			recipients: (author) => this.agentCommunication.snapshotRecipients(author),
			notify: (recipients, notice) => this.agentCommunication.enqueueJournalNotice(recipients, notice),
		})
		this.rootTaskId = owner.taskId
	}

	get isSleeping(): boolean {
		return this.sleepWaiter !== undefined
	}

	/** User input overrides every event/time condition; input itself stays with Task. */
	notifyUserMessage(): void {
		this.sleepWaiter?.finish({ reason: "user_message" })
	}

	/** Register before checking state; no polling, acknowledgement or model execution. */
	async sleep(options: TaskletSleepOptions = {}, signal?: AbortSignal): Promise<TaskletWakeResult> {
		if (this.reconstruction) await this.reconstruction
		const { timeoutMs } = options
		if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647)) {
			throw new Error("Sleep timeoutMs must be an integer between 0 and 2147483647")
		}
		const ids = options.taskletIds === undefined ? undefined : new Set(options.taskletIds)
		if (ids?.size === 0 && timeoutMs === undefined) throw new Error("Time-only sleep requires timeoutMs")
		for (const id of ids ?? []) this.requireChild(id)
		if (this.sleepWaiter) throw new Error("Parent is already sleeping")
		if (this.closing || signal?.aborted) return { reason: "cancelled" }
		return new Promise<TaskletWakeResult>((resolve, reject) => {
			let settled = false
			let timer: ReturnType<typeof setTimeout> | undefined
			const finish = (result: TaskletWakeResult | Error) => {
				if (settled) return
				settled = true
				if (timer !== undefined) clearTimeout(timer)
				signal?.removeEventListener("abort", cancel)
				this.sleepWaiter = undefined
				if (result instanceof Error) reject(result)
				else resolve(result)
			}
			const cancel = () => finish({ reason: "cancelled" })
			const check = () => {
				if (settled) return
				if (this.closing || signal?.aborted) return cancel()
				if (this.owner.hasPendingUserInput()) return finish({ reason: "user_message" })
				const mail = this.agentCommunication.firstPending("Dirac", ids)
				if (mail) return finish({ reason: "mail", from: mail.from, messageId: mail.id })
				const notice = this.agentCommunication.firstPendingJournalNotice("Dirac", ids)
				if (notice) return finish({ reason: "journal", from: notice.author, messageId: notice.message_id })
				const selected = [...this.children.values()].filter((child) => !ids || ids.has(child.record.id))
				const failed = selected.find((child) => child.settlementError)
				if (failed) return finish(new Error(`Tasklet ${failed.record.id} settlement failed: ${failed.settlementError!.message}`))
				const event = selected
					.flatMap((child) => child.events)
					.filter(
						(event) =>
							event.deliveredAt === undefined &&
							event.communication.type !== "lifecycle" &&
							event.communication.type !== "message",
					)
					.sort((a, b) => a.createdAt - b.createdAt)[0]
				if (event) return finish({ reason: "event", taskletId: event.taskletId, eventId: event.id })
				if (timeoutMs !== undefined) return
				// Delivery is not a decision. A child waiting for the parent may have no next event.
				for (const child of selected) {
					for (const { record, resolving } of child.interactions.values()) {
						if (record.status !== "pending" || resolving) continue
						return finish({
							reason: "pending_request", taskletId: child.record.id, requestId: record.id,
							messageType: record.kind === "permission" ? "permission_decision" : "reply",
						})
					}
				}
			}
			this.sleepWaiter = { check, finish }
			signal?.addEventListener("abort", cancel, { once: true })
			if (timeoutMs !== undefined) timer = setTimeout(() => finish({ reason: "timeout" }), timeoutMs)
			check()
		})
	}

	/** Load stopped handles only. No Task, provider request or recorded tool execution is started. */
	reconstruct(): Promise<void> {
		if (this.closing) return Promise.reject(new Error("Tasklet host is shutting down"))
		if (!this.reconstruction) {
			if (this.reservedIds.size || this.children.size || this.starting.size) return Promise.reject(new Error("Tasklet host already owns executions"))
			this.reconstruction = this.restoreRecords().finally(() => this.publishActivityIfChanged())
		}
		return this.reconstruction
	}

	private async restoreRecords(): Promise<void> {
		this.usageProjectionReady = false
		this.communicationProjectionReady = false
		const records = await loadTaskletRecords(this.rootTaskId)
		for (const record of records) this.reservedIds.add(record.id)
		for (const record of records) {
			// Reconstruction owns these stopped records. Persist read-boundary migration
			// without rewriting any conversation or making passive history reads write.
			await saveTaskletRecord(record)
			const events = await loadTaskletEvents(this.address(record.id))
			const child: OwnedTasklet = {
				record,
				events,
				eventWrites: Promise.resolve(),
				interactions: new Map(),
				interactionsClosed: true,
				recordWrites: Promise.resolve(),
				backgroundCommandRunning: false,
				outcomePersisted: false,
			}
			this.children.set(record.id, child)
			let retired = false
			for (const event of events) {
				if (event.communication.type !== "interaction" || event.communication.request.status !== "pending") continue
				event.communication.request.status = "retired"
				event.communication.request.retiredAt = Date.now()
				retired = true
			}
			if (retired) await this.persistEvents(child)
			if (!record.outcome) {
				await this.persistOutcome(child, {
					kind: "interrupted",
					reason: "Root reopened; explicit tasklet resumption required",
					interruptedAt: Date.now(),
				})
			} else {
				// Repair a crash between the durable outcome write and its notification.
				await this.persistOutcomeEvent(child, record.outcome)
				child.outcomePersisted = true
			}
		}
	}

	/** Reproject only after the root's presentation is restored; no child is started. */
	async reconcileRootProjection(): Promise<void> {
		if (this.closing) throw new Error("Tasklet host is shutting down")
		this.usageProjectionReady = true
		this.communicationProjectionReady = true
		for (const child of this.children.values()) {
			if (child.record.usage) await this.persistRecord(child)
			if (child.usageProjectionError) throw child.usageProjectionError
			await this.publishCommunicationEvents(child, structuredClone(child.events), child.outcomePersisted)
		}
		this.publishActivityIfChanged()
	}



	private persistRecord(child: OwnedTasklet): Promise<void> {
		const record = structuredClone(child.record)
		child.recordWrites = child.recordWrites.then(async () => {
			await saveTaskletRecord(record)
			if (!this.usageProjectionReady || !record.usage || child.usageProjectionError) return
			try {
				await this.owner.recordTaskletUsage?.(record.id, record.usage)
			} catch (error) {
				// Keep persisting incurred child spend; surface projection failure at settlement.
				child.usageProjectionError = new Error(getErrorMessage(error), { cause: error })
			}
		})
		return child.recordWrites
	}

	private recordUsage(child: OwnedTasklet, usage: TaskletUsageSnapshot): void {
		if (child.record.outcome) throw new Error("Cannot record usage after tasklet settlement")
		if (JSON.stringify(child.record.usage) === JSON.stringify(usage)) return
		child.record = { ...child.record, usage: structuredClone(usage) }
		// Observe rejection now, but retain the rejecting write for settlement and shutdown.
		void this.persistRecord(child).catch((error) =>
			Logger.error(`[Tasklet ${child.record.id}] Usage persistence failed:`, error),
		)
	}

	/** Resume the existing conversation; acceptance never joins the new assignment. */
	async resume(id: string, message = ""): Promise<TaskletRecord> {
		if (this.reconstruction) await this.reconstruction
		if (this.closing) throw new Error("Tasklet host is shutting down")
		const child = this.requireChild(id)
		if (this.starting.has(id) || child.task || !child.record.outcome || !child.outcomePersisted || child.settlementError) {
			throw new Error(`Tasklet ${id} has not settled successfully for resumption`)
		}
		if (this.listActive().length >= 16) throw new Error("Tasklet active child limit of 16 reached")
		// Validate before clearing committed outcomes or appending a resumed event.
		taskletWorkingConfiguration(this.options.workingConfiguration, child.record.configuration)
		if (child.record.configuration?.sandboxPolicy) resolveSandboxTaskPolicy(
			this.options.stateManager.getSystemDefaultSettingsKey("sandboxSettings"), child.record.configuration.sandboxPolicy,
			this.options.workspaceManager?.getRoots().map((root) => root.path) ?? [this.options.cwd],
		)
		const record = { ...child.record, outcome: undefined }
		// The newly admitted execution is starting even while its acceptance write is pending.
		child.settling = false
		const acceptance = this.acceptResume(child, record, message)
		this.starting.set(id, { record, acceptance })
		this.publishActivityIfChanged()
		try {
			return await acceptance
		} catch (error) {
			this.agentCommunication.discard(id)
			throw error
		} finally {
			this.starting.delete(id)
			this.publishActivityIfChanged()
		}
	}

	private async acceptResume(child: OwnedTasklet, record: TaskletRecord, message: string): Promise<TaskletRecord> {
		await saveTaskletRecord(record)
		child.record = record
		child.outcomePersisted = false
		child.failedTranscript = undefined
		child.failedPresentationPosition = undefined
		child.settlement = undefined
		child.interactions.clear()
		child.interactionsClosed = false
		child.events.push({
			id: ulid(),
			taskletId: record.id,
			createdAt: Date.now(),
			communication: { type: "lifecycle", state: "resumed", assignment: message },
		})
		return this.launch(child, message)
	}

	/** Persist acceptance and launch, without waiting for the assignment to finish. */
	async start(input: { title: string; prompt: string } & TaskletStartOptions): Promise<TaskletRecord> {
		if (this.reconstruction) await this.reconstruction
		if (this.closing) throw new Error("Tasklet host is shutting down")
		const title = input.title.trim()
		const prompt = input.prompt.trim()
		if (!title || !prompt) throw new Error("Tasklet title and prompt must be non-empty")
		const configuration = await resolveTaskletConfiguration(
			input, this.options.workingConfiguration, StateManager.get().getSystemDefaultSettingsKey("subagentRoles"),
			this.options.getParentModel?.(),
		)
		if (input.sandbox !== undefined) configuration.sandboxPolicy = captureSandboxTaskPolicy(
			this.options.stateManager.getSystemDefaultSettingsKey("sandboxSettings"), input.sandbox,
			this.options.workspaceManager?.getRoots().map((root) => root.path) ?? [this.options.cwd],
		)
		// Configuration loading may yield to reconstruction or root shutdown before admission.
		if (this.reconstruction) await this.reconstruction
		if (this.closing) throw new Error("Tasklet host is shutting down")
		if (this.reservedIds.size >= 256) throw new Error("Tasklet retained identity limit of 256 reached")
		if (this.listActive().length >= 16) throw new Error("Tasklet active child limit of 16 reached")
		const id = createTaskletId(this.reservedIds)
		this.reservedIds.add(id)
		const record: TaskletRecord = {
			id,
			configuration,
			role: configuration.name,
			rootTaskId: this.rootTaskId,
			conversationUlid: ulid(),
			title,
			prompt,
			createdAt: Date.now(),
		}
		const acceptance = this.acceptAndStart(record)
		this.starting.set(record.id, { record, acceptance })
		this.publishActivityIfChanged()
		try {
			return await acceptance
		} catch (error) {
			this.agentCommunication.discard(record.id)
			throw error
		} finally {
			this.starting.delete(record.id)
			this.publishActivityIfChanged()
		}
	}

	private async acceptAndStart(record: TaskletRecord): Promise<TaskletRecord> {
		// No Task or live handle exists if this initial write fails.
		await saveTaskletRecord(record)
		const child: OwnedTasklet = {
			record,
			backgroundCommandRunning: false,
			outcomePersisted: false,
			events: [],
			eventWrites: Promise.resolve(),
			interactions: new Map(),
			interactionsClosed: false,
			recordWrites: Promise.resolve(),
		}
		this.children.set(record.id, child)
		child.events.push({
			id: ulid(),
			taskletId: record.id,
			createdAt: record.createdAt,
			communication: { type: "lifecycle", state: "accepted" },
		})
		return this.launch(child)
	}

	private async launch(
		child: OwnedTasklet,
		resumeMessage?: string,
	): Promise<TaskletRecord> {
		const record = child.record
		// A start admitted before shutdown still owns its write, but must not launch late work.
		try {
			if (!this.closing) await this.persistEvents(child)
			if (!this.closing && record.configuration?.sandboxPolicy) resolveSandboxTaskPolicy(
				this.options.stateManager.getSystemDefaultSettingsKey("sandboxSettings"), record.configuration.sandboxPolicy,
				this.options.workspaceManager?.getRoots().map((root) => root.path) ?? [this.options.cwd],
			)
			// Communication persistence can yield to shutdown; never construct late work.
			child.task = this.closing ? undefined : new this.TaskConstructor({
				...this.options,
				workingConfiguration: taskletWorkingConfiguration(
					this.options.workingConfiguration,
					record.configuration,
				),
				taskId: record.id,
				conversationUlid: record.conversationUlid,
				task: record.prompt,
				executionProfile: "tasklet",
				updateTaskHistory: async () => [],
				postStateToWebview: unavailableForegroundCallback,
				reinitExistingTaskFromId: unavailableForegroundCallback,
				cancelTask: unavailableForegroundCallback,
				tasklet: {
					agentCommunication: this.agentCommunication,
					sharedJournal: this.sharedJournal,
					commandCapabilities: this.owner.commandCapabilities,
					commandApprovals: new TaskletCommandApprovals(
						child.record.commandGrants,
						(command) => {
							const permissions = this.owner.getPermissionCommandController?.()
							if (!permissions) throw new Error("Command permission authority is unavailable")
							return permissions.getCommandRestrictionContext(command)
						},
						() => {
							if (this.closing || child.interactionsClosed || child.record.outcome || !child.task?.getAgentCommunicationState().accepts_messages) {
								throw new Error("Tasklet command approval authority is inactive")
							}
						},
					),
					hasPendingInteraction: () => [...child.interactions.values()].some(({ record }) => record.status === "pending"),
					configuration: record.configuration,
					getParentWorkingConfiguration: () => this.options.workingConfiguration,
					getPermissionCommandController: this.owner.getPermissionCommandController,
					withMutationAuthorization: (toolName, mutation) => this.owner.withMutationAuthorization(toolName, mutation),
					retainMutationUntil: (completion) => this.owner.retainMutationUntil(completion),
					counterparty: {
						publishCommunicationCard: async (card) => { await this.publishCommunicationCard(child, card) },
						recordResponse: async (response) => {
							if (child.interactionsClosed || this.closing) throw new Error("Tasklet counterparty is closed")
							if (response.operation !== "progress")
								throw new Error("Only progress may be observed before settlement")
							child.events.push({
								id: ulid(),
								taskletId: record.id,
								createdAt: Date.now(),
								communication: { type: "response", response: structuredClone(response) },
							})
							this.sleepWaiter?.check()
							await this.persistEvents(child)
						},
						requestInteraction: (request, signal) => this.waitForInteraction(child, request, signal),
					},
					storageAddress: this.address(record.id),
					usage: record.usage,
					recordUsage: (usage) => this.recordUsage(child, usage),
					// Routine activity remains in the child's transcript, not the communication queue.
					postStateToOwner: async () => { },
					postPresentationToOwner: async () => { },
					updateBackgroundCommandState: (running) => {
						child.backgroundCommandRunning = running
					},
				},
			})
		} catch (error) {
			child.settlement = this.persistOutcome(child, {
				kind: "failed",
				error: serializeTaskError(error),
				failedAt: Date.now(),
			})
			await child.settlement
			return structuredClone(child.record)
		}
		if (!child.task) {
			child.settlement = this.persistOutcome(child, {
				kind: "interrupted",
				reason: "Root Task closed during tasklet startup",
				interruptedAt: Date.now(),
			})
			await child.settlement
			return structuredClone(child.record)
		}
		child.settlement = this.observeRun(child, child.task, resumeMessage)
		// Retain the rejecting promise for controls; observe it now to avoid an unhandled rejection.
		void child.settlement.catch((error) => Logger.error(`[Tasklet ${record.id}] Settlement failed:`, error))
		return structuredClone(record)
	}

	/** Serialize complete snapshots; later writes include every retained communication. */
	private persistEvents(child: OwnedTasklet, deliveredIds: ReadonlySet<string> = new Set()): Promise<void> {
		const write = async () => {
			const deliveredAt = Date.now()
			const snapshot = structuredClone(child.events.map((event) => ({
				...event,
				deliveredAt: deliveredIds.has(event.id) ? (event.deliveredAt ?? deliveredAt) : event.deliveredAt,
			})))
			await saveTaskletEvents(this.address(child.record.id), snapshot)
			for (const event of child.events) {
				if (deliveredIds.has(event.id)) event.deliveredAt ??= deliveredAt
			}
			await this.publishCommunicationEvents(child, snapshot)
		}
		// A subsequent full snapshot may retry a failed write; the original caller still sees its failure.
		child.eventWrites = child.eventWrites.then(write, write)
		void child.eventWrites.catch((error) =>
			Logger.error(`[Tasklet ${child.record.id}] Communication persistence failed:`, error),
		)
		return child.eventWrites
	}

	/** Display failure is observable, but never changes delivery, interaction, or settlement authority. */
	private async publishCommunicationCard(child: OwnedTasklet, card: Readonly<Card>): Promise<boolean> {
		try {
			await this.owner.publishCommunicationCard?.(child.record.id, card)
			return true
		} catch (error) {
			child.presentationError = serializeTaskError(error)
			Logger.error(`[Tasklet ${child.record.id}] Communication publication failed:`, error)
			return false
		}
	}

	private async publishCommunicationEvents(child: OwnedTasklet, events: readonly TaskletEvent[], includeOutcomes = false): Promise<void> {
		if (!this.communicationProjectionReady || !this.owner.publishCommunicationCard) return
		for (const event of events) {
			if (event.communication.type === "outcome" && !includeOutcomes) continue
			const card = taskletCommunicationCard(event, child.record.role)
			if (!card) continue
			const key = `${child.record.id}:${card.id}`
			const snapshot = JSON.stringify(card)
			if (this.publishedCommunicationCards.get(key) === snapshot) continue
			if (await this.publishCommunicationCard(child, card)) this.publishedCommunicationCards.set(key, snapshot)
		}
	}

	/** No claims or model execution: the root consumes this bounded snapshot in its serial request flow. */
	async prepareEventDelivery(): Promise<{ content: DiracTextContentBlock[]; acknowledge: () => Promise<void> } | undefined> {
		if (this.closing) return undefined
		const pending = [...this.children.values()]
			.flatMap((child) =>
				// Acceptance/resumption are returned by the initiating control, not unsolicited child input.
				child.events
					.filter(
						(event) =>
							event.deliveredAt === undefined &&
							event.communication.type !== "lifecycle" &&
							event.communication.type !== "message",
					)
					.map((event) => ({ child, event })),
			)
			.sort((a, b) => a.event.createdAt - b.event.createdAt)
			.slice(0, 8)
		if (!pending.length) return undefined
		const children = [...new Set(pending.map(({ child }) => child))]
		// A new delivery attempt also retries a previously failed full snapshot/receipt write.
		await Promise.all(children.map((child) => this.persistEvents(child)))
		if (this.closing) return undefined
		const content: DiracTextContentBlock[] = pending.map(({ child, event }) => {
			const full = JSON.stringify(event.communication)
			const preview =
				full.length > 1200
					? `${full.slice(0, 1200)}… [preview only; subagents operation=inspect view=messages retrieves exact paged content]`
					: full
			return {
				type: "text",
				taskletEventIds: [event.id],
				text: `[Tasklet communication: ${event.taskletId}; event ${event.id}; title ${JSON.stringify(child.record.title.slice(0, 300))}]\n${preview}`,
			}
		})
		return {
			content,
			acknowledge: async () => {
				if (this.closing) throw new Error("Tasklet host is shutting down")
				await Promise.all(
					children.map((child) =>
						this.persistEvents(
							child,
							new Set(pending.filter((entry) => entry.child === child).map(({ event }) => event.id)),
						),
					),
				)
			},
		}
	}

	/** Cheap lifecycle projection; provider activity and transcript changes never determine ownership. */
	observationSummary(): TaskletActivitySummary {
		let activeCount = this.starting.size
		for (const child of this.children.values()) {
			if (!this.starting.has(child.record.id) && this.ownsUnsettledExecution(child)) activeCount++
		}
		return { rootTaskId: this.rootTaskId, sourceId: this.observationSourceId, availability: "live", activeCount }
	}

	observationInventory(filter: "active" | "all" = "all"): TaskletInventoryRow[] {
		const rows = new Map<string, TaskletInventoryRow>()
		for (const { record } of this.starting.values()) {
			rows.set(record.id, { taskletId: record.id, title: record.title, role: record.role, state: "starting" })
		}
		for (const child of this.children.values()) {
			if (filter === "active" && !this.ownsUnsettledExecution(child)) continue
			rows.set(child.record.id, {
				taskletId: child.record.id,
				title: child.record.title,
				role: child.record.role,
				state: this.observedChildState(child),
			})
		}
		return [...rows.values()]
	}


	/** Live messages are borrowed for immediate bounded paging; never clone the entire child history here. */
	async readObservationTranscript(id: string) {
		const admitted = this.starting.get(id)
		const child = this.children.get(id)
		if (!child) {
			if (!admitted) throw new Error(`Unknown tasklet ${id}`)
			return {
				taskletId: id,
				title: admitted.record.title,
				role: admitted.record.role,
				state: "starting" as TaskletObservedState,
				messages: [] as TaskletTranscript["presentation"],
				presentationOffset: -1,
				presentationGeneration: 0,
				presentationRevision: undefined as string | undefined,
				outcome: undefined as TaskRunOutcome | undefined,
			}
		}
		const task = child.task
		const record = child.record
		let presentation: { messages: TaskletTranscript["presentation"]; lastOffset: number; generation: number; revision?: string }
		if (task) {
			presentation = {
				messages: task.messageStateHandler.getDiracMessages(),
				lastOffset: task.messageStateHandler.getPresentationOffset(),
				generation: task.messageStateHandler.getPresentationStateGeneration(),
			}
		} else if (child.failedTranscript) {
			presentation = {
				messages: child.failedTranscript.presentation,
				lastOffset: child.failedPresentationPosition!.offset,
				generation: child.failedPresentationPosition!.generation,
			}
		} else {
			const saved = await readSavedPresentationHistory(this.address(id))
			presentation = {
				...saved,
				generation: 0,
				revision: createHash("sha256").update(JSON.stringify(saved.messages)).digest("hex"),
			}
		}
		// Disk reads must not mix a retired snapshot with a newly admitted run.
		if (child.task !== task || this.starting.get(id) !== admitted || child.record.outcome !== record.outcome) {
			throw new Error(`Tasklet ${id} changed during observation; refresh the transcript`)
		}
		return {
			taskletId: id,
			title: record.title,
			role: record.role,
			state: this.observedChildState(child),
			messages: presentation.messages,
			presentationOffset: presentation.lastOffset,
			presentationGeneration: presentation.generation,
			presentationRevision: presentation.revision,
			outcome: this.ownsUnsettledExecution(child) ? undefined : child.record.outcome,
		}
	}

	private ownsUnsettledExecution(child: OwnedTasklet): boolean {
		return this.starting.has(child.record.id) || !child.outcomePersisted || child.settlementError !== undefined
	}

	private observedChildState(child: OwnedTasklet): TaskletObservedState {
		if (child.settlementError) return "settlement_failed"
		if (this.starting.has(child.record.id)) return "starting"
		if (child.outcomePersisted && child.record.outcome) {
			return child.record.outcome.kind === "cancelled" ? "interrupted" : child.record.outcome.kind
		}
		if (child.settling || child.record.outcome) return "settling"
		for (const { record } of child.interactions.values()) {
			if (record.status === "pending") return "waiting_for_parent"
		}
		return child.task ? "running" : "starting"
	}

	private publishActivityIfChanged(): void {
		const activeCount = this.observationSummary().activeCount!
		if (activeCount === this.publishedActiveCount) return
		this.publishedActiveCount = activeCount
		void Promise.resolve().then(() => this.owner.postTaskletActivity?.()).catch((error) =>
			Logger.error(`[Tasklet host ${this.rootTaskId}] Activity publication failed:`, error),
		)
	}

	/** Includes admitted starts, input waits and unsettled outcomes, not just provider activity. */
	listActive(): Array<Pick<TaskletRecord, "id" | "title">> {
		const active = new Map<string, Pick<TaskletRecord, "id" | "title">>()
		for (const { record } of this.starting.values()) active.set(record.id, { id: record.id, title: record.title })
		for (const child of this.children.values()) {
			if (this.ownsUnsettledExecution(child)) {
				active.set(child.record.id, { id: child.record.id, title: child.record.title })
			}
		}
		return [...active.values()]
	}

	getCompletionBlocker(): string | undefined {
		const failed = [...this.children.values()].filter((child) => child.settlementError)
		if (failed.length) {
			return `Tasklet settlement failed: ${failed.map(({ record, settlementError }) => `${record.id} (${record.title}): ${settlementError!.message}`).join("; ")}. The root cannot complete with unsettled child results.`
		}
		const active = this.listActive()
		if (!active.length) return undefined
		return `Active tasklets: ${active.map(({ id, title }) => `${id} (${title})`).join(", ")}. Let them finish or interrupt them before completing.`
	}

	/** Commit an idle root's terminal boundary without admitting a later child. */
	closeAdmissionIfIdle(): void {
		const blocker = this.getCompletionBlocker()
		if (blocker) throw new Error(blocker)
		this.closing = true
		this.agentCommunication.close()
	}

	/** Close admission synchronously, then join every admitted writer and execution. */
	shutdown(): Promise<void> {
		this.closing = true
		this.agentCommunication.close()
		this.sleepWaiter?.finish({ reason: "cancelled" })
		for (const child of this.children.values()) this.retireInteractions(child)
		this.shutdownPromise ??= this.stopOwnedTasklets()
		return this.shutdownPromise
	}

	private async stopOwnedTasklets(): Promise<void> {
		const journalResults = Promise.allSettled([this.sharedJournal.close()])
		const reconstruction = await Promise.allSettled(this.reconstruction ? [this.reconstruction] : [])
		const results = await Promise.allSettled([
			...[...this.starting.values()].map(({ acceptance }) => acceptance),
			...[...this.children.keys()].map((id) => this.interrupt(id, "Root Task closed")),
		])
		await Promise.allSettled([...this.messages])
		// Cancellation/decision errors belong to callers. Incomplete escalation cleanup also retains root ownership.
		await Promise.allSettled([...this.resolutions])
		const eventResults = await Promise.allSettled(
			[...this.children.values()].flatMap((child) => [child.eventWrites, child.recordWrites]),
		)
		const failures = [
			...(await journalResults).flatMap((result) => result.status === "rejected" ? [result.reason] : []),
			...reconstruction.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
			...results.filter((result) => result.status === "rejected").map((result) => result.reason),
			...this.interactionCleanupFailures,
			...eventResults.filter((result) => result.status === "rejected").map((result) => result.reason),
			...[...this.children.values()].flatMap((child) => (child.usageProjectionError ? [child.usageProjectionError] : [])),
		]
		if (failures.length) throw new AggregateError(failures, "Tasklet shutdown failed")
	}

	listSummaries(query: TaskletInspectionQuery = {}) {
		return pageInspectionItems(
			[...this.children.keys()].map((id) => summarizeTasklet(this.inspect(id))),
			query,
		)
	}

	async query(id: string, query: TaskletInspectionQuery = {}) {
		const child = this.requireChild(id)
		return inspectTasklet(
			{
				inspection: this.inspect(id),
				events: structuredClone(child.events),
				readConversation: async () =>
					structuredClone(
						child.failedTranscript?.conversation ??
						child.task?.messageStateHandler.getApiConversationHistory() ??
						(await getSavedApiConversationState(this.address(id))).messages,
					),
			},
			query,
		)
	}

	list(): TaskletInspection[] {
		return [...this.children.keys()].map((id) => this.inspect(id))
	}

	inspect(id: string): TaskletInspection {
		const child = this.requireChild(id)
		return structuredClone({
			...child.record,
			responses: child.events.flatMap((event) =>
				event.communication.type === "response" ? [event.communication.response] : [],
			),
			interactions: child.events.flatMap((event) =>
				event.communication.type === "interaction" ? [event.communication.request] : [],
			),
			executionStatus: this.agentCommunication.isWaiting(id) ? "waiting_for_message" : child.task?.stateView.status,
			backgroundCommandRunning: child.backgroundCommandRunning,
			lastActivityAt: child.task?.messageStateHandler.getDiracMessages().at(-1)?.ts ?? child.events.at(-1)?.createdAt,
			outcomePersisted: child.outcomePersisted,
			settlementError: child.settlementError,
			presentationError: child.presentationError,
		})
	}

	async readTranscript(id: string) {
		const child = this.requireChild(id)
		if (child.failedTranscript) return structuredClone(child.failedTranscript)
		if (child.task) {
			return structuredClone({
				conversation: child.task.messageStateHandler.getApiConversationHistory(),
				presentation: child.task.messageStateHandler.getDiracMessages(),
			})
		}
		const [conversation, presentation] = await Promise.all([
			getSavedApiConversationState(this.address(id)),
			getSavedPresentationHistory(this.address(id)),
		])
		return { conversation: conversation.messages, presentation: presentation.messages }
	}

	/** Validate the entire fixed batch before applying independent addressed messages. */
	async message(items: TaskletMessage[]): Promise<TaskletMessageResult[]> {
		if (this.closing) throw new Error("Tasklet host is shutting down")
		if (!Array.isArray(items) || items.length === 0 || items.length > 20)
			throw new Error("messages must contain between 1 and 20 addressed items")
		const targets = new Set<string>()
		for (const item of items) {
			if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Each message must be an object")
			const identity = (value: unknown) =>
				typeof value === "string" && value.trim().length > 0 && Buffer.byteLength(JSON.stringify(value), "utf8") <= 128
			const text = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value.length <= 8000
			if (!identity(item.taskletId)) throw new Error("Message requires a bounded tasklet ID")
			let fields: string[]
			if (item.type === "guidance") {
				fields = ["taskletId", "type", "text"]
				if (!text(item.text)) throw new Error("Guidance requires text of at most 8000 characters")
			} else if (item.type === "reply" || item.type === "permission_decision") {
				if (!identity(item.requestId)) throw new Error("Reply requires the exact bounded request ID")
				if (item.type === "permission_decision") {
					fields = ["taskletId", "type", "requestId", "decision", "text"]
					if (!["approve", "reject", "escalate"].includes(item.decision)) throw new Error("Invalid permission decision")
					if (item.text !== undefined && !text(item.text))
						throw new Error("Permission decision explanation requires text of at most 8000 characters")
				} else {
					fields = ["taskletId", "type", "requestId", "text", "action"]
					if (
						(item.text === undefined && item.action === undefined) ||
						(item.text !== undefined && !text(item.text)) ||
						(item.action !== undefined && !text(item.action))
					) {
						throw new Error("A reply requires bounded text or an exact displayed action")
					}
				}
			} else throw new Error("Unknown tasklet message type")
			if (Object.keys(item).some((key) => !fields.includes(key))) throw new Error("Unexpected message field")
			const target = JSON.stringify([
				item.taskletId,
				"requestId" in item ? ["request", item.requestId] : [item.type, item.text],
			])
			if (targets.has(target)) throw new Error("Duplicate or conflicting message targets in batch")
			targets.add(target)
		}
		const delivery = Promise.all(items.map((item) => this.applyMessage(item)))
		this.messages.add(delivery)
		try {
			return await delivery
		} finally {
			this.messages.delete(delivery)
		}
	}

	private async applyMessage(item: TaskletMessage): Promise<TaskletMessageResult> {
		const child = this.children.get(item.taskletId)
		const base = {
			taskletId: item.taskletId,
			title: child?.record.title,
			role: child?.record.role,
			...("requestId" in item ? { requestId: item.requestId } : {}),
		}
		if (!child) return { ...base, status: "stale", error: "Tasklet does not belong to this root" }
		try {
			if (item.type === "guidance") {
				const id = ulid()
				const text = item.text
				child.events.push({
					id,
					taskletId: item.taskletId,
					createdAt: Date.now(),
					communication: { type: "message", message: structuredClone(item) },
				})
				await this.persistEvents(child)
				await this.steer(item.taskletId, text)
				return { ...base, messageId: id, status: "queued" }
			}
			if (!("requestId" in item)) throw new Error("Reply requires a request ID")
			const request = child.events
				.flatMap((event) => (event.communication.type === "interaction" ? [event.communication.request] : []))
				.find((request) => request.id === item.requestId)
			const addressed = { ...base, request: request?.card.header.slice(0, 200) }
			if (!request || request.status === "retired") return { ...addressed, status: "stale" }
			if (item.type === "permission_decision" && !request.permissionOperation && !request.permissionRequestKind) {
				throw new Error("Use a reply for questions and operational choices")
			}
			if (
				item.type === "reply" &&
				item.action !== undefined &&
				item.action !== DiracAskResponse.MESSAGE &&
				!request.card.actions?.some((action) => action.value === item.action)
			)
				throw new Error("Reply action is not a displayed choice")
			const decision: TaskletInteractionDecision =
				item.type === "permission_decision"
					? { operation: item.decision }
					: {
						operation: "answer",
						response: {
							action: item.action ?? DiracAskResponse.MESSAGE,
							response: Object.values(DiracAskResponse).includes(item.action as DiracAskResponse)
								? (item.action as DiracAskResponse)
								: DiracAskResponse.MESSAGE,
							...(item.action === undefined ? {} : { value: item.action }),
							...(item.text === undefined ? {} : { text: item.text }),
						},
					}
			if (request.status === "resolved") {
				if (JSON.stringify(request.decision) !== JSON.stringify(decision))
					throw new Error("Request already resolved with a different decision")
				await this.persistEvents(child)
				return { ...addressed, status: "already_resolved" }
			}
			const result = await this.resolveInteraction(
				item.taskletId, item.requestId, decision, item.type === "permission_decision" ? item.text : undefined,
			)
			return { ...addressed, status: result.status }
		} catch (error) {
			return { ...base, status: "failed", error: getErrorMessage(error).slice(0, 1000) }
		}
	}

	/** Rebuilt from authoritative records on every request, independently of narrative compaction. */
	supervisionSnapshot(): string | undefined {
		if (!this.children.size) return undefined
		const children = [...this.children.values()]
		const relevant = [
			...children.filter((child) => !child.record.outcome),
			...children.filter((child) => child.record.outcome).slice(-5),
		]
		const entries = relevant.map((child) => {
			const pending = child.events.flatMap((event) =>
				event.communication.type === "interaction" && event.communication.request.status === "pending"
					? [event.communication.request]
					: [],
			)
			return {
				id: child.record.id,
				title: child.record.title.slice(0, 80),
				role: child.record.role,
				status: child.record.outcome?.kind ?? (this.agentCommunication.isWaiting(child.record.id) ? "waiting_for_message" : child.task?.stateView.status ?? "accepted"),
				pendingRequestCount: pending.length,
				pendingRequests: pending.slice(0, 10).map((request) => ({
					id: request.id,
					kind: request.kind,
					header: request.card.header.slice(0, 160),
				})),
			}
		})
		return JSON.stringify({
			totalOwned: children.length,
			current: pageInspectionItems(entries, { limit: 20 }),
			instruction:
				"Authoritative supervision snapshot, not a message or acknowledgement. Use subagents list/inspect for additional children, exact requests, or committed results. Completion requires no active children.",
		})
	}

	/** Uses the engine's admission check; startup/terminal states can reject steering. */
	async steer(id: string, message: string): Promise<{ id: string; messageId: string; accepted: true }> {
		const child = this.requireChild(id)
		if (!child.task || child.record.outcome) throw new Error(`Tasklet ${id} is not running`)
		const messageId = await child.task.enqueueSteeringMessage(message)
		return { id, messageId, accepted: true }
	}

	/** Explicit parent decisions only. An approval outside current authority leaves the request pending. */
	async resolveInteraction(id: string, requestId: string, decision: TaskletInteractionDecision, explanation?: string): Promise<TaskletResolution> {
		const child = this.requireChild(id)
		const interaction = child.interactions.get(requestId)
		if (!interaction || interaction.record.status !== "pending" || this.closing || child.interactionsClosed) {
			throw new Error(`Tasklet interaction ${requestId} is not pending for ${id}`)
		}
		if (interaction.resolving) throw new Error(`Tasklet interaction ${requestId} is already being resolved`)
		interaction.resolving = true
		const resolution = this.applyInteractionDecision(child, interaction, structuredClone(decision), explanation)
		this.resolutions.add(resolution)
		try {
			return await resolution
		} catch (error) {
			if (error instanceof TaskletEscalationCleanupError) this.interactionCleanupFailures.push(error)
			throw error
		} finally {
			interaction.resolving = false
			this.resolutions.delete(resolution)
			if (interaction.record.status === "pending") this.sleepWaiter?.check()
		}
	}

	private async applyInteractionDecision(
		child: OwnedTasklet,
		interaction: PendingTaskletInteraction,
		decision: TaskletInteractionDecision,
		explanation?: string,
	): Promise<TaskletResolution> {
		const request = interaction.record
		const signal = interaction.cancellation.signal
		const permission = request.permissionOperation !== undefined || request.permissionRequestKind !== undefined
		let result: TaskletInteractionResult
		let assertAuthorityCurrent: (() => void) | undefined
		switch (decision.operation) {
			case "answer":
				if (permission) throw new Error("Permission requests require approve, reject or escalate, not an answer")
				result = decision.response
				break
			case "reject":
				result = { action: DiracAskResponse.REJECT, response: DiracAskResponse.REJECT }
				break
			case "approve": {
				if (!permission) throw new Error("Use answer for questions and operational choices")
				const authority = await this.owner.authorizePermission(structuredClone(request), signal)
				signal.throwIfAborted()
				authority.assertCurrent()
				if (!authority.approved) return { status: "requires_user_approval" }
				assertAuthorityCurrent = authority.assertCurrent
				result = { action: DiracAskResponse.APPROVE, response: DiracAskResponse.APPROVE }
				break
			}
			case "escalate":
				if (permission) this.owner.assertPermissionAllowed(request)
				result = await this.owner.escalateInteraction(
					{ id: child.record.id, title: child.record.title },
					structuredClone(request),
					signal,
				)
				break
			default:
				throw new Error("Unknown tasklet interaction decision")
		}
		signal.throwIfAborted()
		if (permission && result.userEdits !== undefined)
			throw new Error("Tasklet approval cannot change the requested operation")
		if (permission && (result.action === DiracAskResponse.APPROVE || result.response === DiracAskResponse.APPROVE)) {
			this.owner.assertPermissionAllowed(request)
			assertAuthorityCurrent?.()
		}
		// Commentary is delivered to the child, never used as authority or retry identity.
		if (explanation !== undefined) {
			result = { ...result, text: [explanation, result.text].filter((text) => text !== undefined).join("\n\n") }
		}
		request.decision = structuredClone(decision)
		interaction.resolve(result)
		this.agentCommunication.notifyControl(child.record.id)
		await this.persistEvents(child)
		return { status: "resolved" }
	}

	/** Abort is not settlement: retain ownership through the run and outcome write. */
	async interrupt(id: string, reason?: string): Promise<TaskletInspection> {
		const acceptance = this.starting.get(id)?.acceptance
		if (acceptance) await acceptance
		const child = this.requireChild(id)
		this.retireInteractions(child)
		const results = await Promise.allSettled([
			child.task && !child.record.outcome ? child.task.abortTask({ kind: "interrupted", reason }) : undefined,
			child.settlement,
		])
		const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason)
		if (failures.length) throw new AggregateError(failures, `Tasklet ${id} interruption failed`)
		return this.inspect(id)
	}

	private async observeRun(child: OwnedTasklet, task: Task, resumeMessage?: string): Promise<void> {
		let outcome: TaskRunOutcome
		try {
			outcome =
				resumeMessage === undefined
					? await task.startTask(child.record.prompt)
					: await task.resumeTaskFromHistory(undefined, { taskletResumeMessage: resumeMessage })
		} catch (error) {
			// Task normally returns a failed outcome, including finalization errors.
			// A rejected start still requires cancellation before persistence retirement.
			const failures: unknown[] = [error]
			try {
				await task.abortTask()
			} catch (abortError) {
				failures.push(abortError)
			}
			outcome = {
				kind: "failed",
				failedAt: Date.now(),
				error: serializeTaskError(failures.length > 1 ? new AggregateError(failures, "Tasklet startup failed") : error),
			}
		}
		child.settling = true
		const settlementFailures: unknown[] = []
		// A failed run outcome can include a failed final flush. It is not proof that
		// persistence retired successfully, so verify the engine's idempotent retirement.
		try {
			await task.retirePersistence()
		} catch (error) {
			settlementFailures.push(error)
			child.settlementError = serializeTaskError(error)
			if (outcome.kind !== "failed") {
				outcome = { kind: "failed", failedAt: Date.now(), error: serializeTaskError(error) }
			}
		}
		if (outcome.kind === "failed") {
			child.failedTranscript = structuredClone({
				conversation: task.messageStateHandler.getApiConversationHistory(),
				presentation: task.messageStateHandler.getDiracMessages(),
			})
			child.failedPresentationPosition = {
				offset: task.messageStateHandler.getPresentationOffset(),
				generation: task.messageStateHandler.getPresentationStateGeneration(),
			}
		}
		try {
			await this.persistOutcome(child, outcome)
		} catch (error) {
			settlementFailures.push(error)
		}
		if (settlementFailures.length) {
			const error =
				settlementFailures.length === 1
					? settlementFailures[0]
					: new AggregateError(settlementFailures, "Tasklet persistence settlement failed")
			child.settlementError = serializeTaskError(error)
			throw error
		}
	}

	private async persistOutcomeEvent(child: OwnedTasklet, outcome: TaskRunOutcome): Promise<void> {
		const createdAt =
			outcome.kind === "completed"
				? outcome.completedAt
				: outcome.kind === "failed"
					? outcome.failedAt
					: outcome.kind === "interrupted"
						? outcome.interruptedAt
						: outcome.cancelledAt
		const id = `outcome:${child.record.id}:${outcome.kind}:${createdAt}`
		const existing = child.events.find(
			(event) =>
				event.communication.type === "outcome" &&
				(event.id === id || JSON.stringify(event.communication.outcome) === JSON.stringify(outcome)),
		)
		if (existing) {
			await this.persistEvents(child)
			return
		}
		child.events.push({
			id,
			taskletId: child.record.id,
			createdAt,
			communication: { type: "outcome", outcome: structuredClone(outcome) },
		})
		await this.persistEvents(child)
	}

	private async persistOutcome(child: OwnedTasklet, outcome: TaskRunOutcome): Promise<void> {
		child.settling = true
		this.agentCommunication.discard(child.record.id)
		this.retireInteractions(child)
		child.record = { ...child.record, outcome }
		try {
			await this.persistRecord(child)
			if (child.usageProjectionError) throw child.usageProjectionError
			await this.persistOutcomeEvent(child, outcome)
			// Publish resumable settlement and release the execution together, without an
			// asynchronous gap between a successful inspection and an explicit resume.
			child.outcomePersisted = true
		} catch (error) {
			child.settlementError = serializeTaskError(error)
			throw error
		} finally {
			child.task = undefined
			child.backgroundCommandRunning = false
			this.publishActivityIfChanged()
			this.sleepWaiter?.check()
		}
		await this.publishCommunicationEvents(child, structuredClone(child.events), true)
	}

	private waitForInteraction(
		child: OwnedTasklet,
		request: TaskInteractionRequest,
		signal: AbortSignal,
	): Promise<TaskletInteractionResult> {
		signal.throwIfAborted()
		if (this.closing || child.interactionsClosed || child.record.outcome) throw new Error("Tasklet counterparty is closed")
		if ([...child.interactions.values()].some(({ record }) => record.card.id === request.card.id)) {
			throw new Error(`Tasklet interaction for card ${request.card.id} already exists`)
		}
		const id = ulid()
		const kind =
			request.permissionOperation || request.permissionRequestKind
				? "permission"
				: request.card.rawInput?.operation === "question"
					? "question"
					: "operational"
		const record: TaskletInteraction = { ...structuredClone(request), id, kind, status: "pending", createdAt: Date.now() }
		const cancellation = new AbortController()
		child.events.push({
			id,
			taskletId: child.record.id,
			createdAt: record.createdAt,
			communication: { type: "interaction", request: record },
		})
		this.sleepWaiter?.check()
		const waiting = new Promise<TaskletInteractionResult>((resolve, reject) => {
			const retire = () => {
				if (record.status !== "pending") return
				record.status = "retired"
				record.retiredAt = Date.now()
				signal.removeEventListener("abort", retire)
				const error = new Error(`Tasklet interaction ${id} retired`)
				cancellation.abort(error)
				reject(error)
				void this.persistEvents(child)
			}
			child.interactions.set(id, {
				record,
				cancellation,
				resolving: false,
				retire,
				resolve: (result) => {
					cancellation.signal.throwIfAborted()
					if (record.status !== "pending") throw new Error(`Tasklet interaction ${id} is not pending`)
					record.status = "resolved"
					record.resolvedAt = Date.now()
					record.resolution = structuredClone(result)
					signal.removeEventListener("abort", retire)
					resolve(structuredClone(result))
				},
			})
			signal.addEventListener("abort", retire, { once: true })
		})
		// Observe both immediately: cancellation can precede the first disk write.
		return Promise.all([waiting, this.persistEvents(child)]).then(([result]) => result)
	}

	private retireInteractions(child: OwnedTasklet): void {
		child.interactionsClosed = true
		for (const interaction of child.interactions.values()) interaction.retire()
	}

	private requireChild(id: string): OwnedTasklet {
		const child = this.children.get(id)
		if (!child) throw new Error(`Tasklet ${id} does not belong to root ${this.rootTaskId}`)
		return child
	}

	private address(id: string) {
		return { kind: "tasklet" as const, rootTaskId: this.rootTaskId, taskletId: id }
	}
}

async function unavailableForegroundCallback(): Promise<never> {
	throw new Error("Tasklet cannot use a foreground lifecycle callback")
}


/** Pick only selection fields, never arbitrary persisted settings or credentials. */
function copyModelSelection(selection: ModelProviderSelection): ModelProviderSelection {
	const fields: ModelProviderSelection = {
		provider: selection.provider, modelId: selection.modelId, modelInfo: selection.modelInfo,
		openAiProfileName: selection.openAiProfileName, vsCodeLmModelSelector: selection.vsCodeLmModelSelector,
		awsBedrockCustomSelected: selection.awsBedrockCustomSelected,
		awsBedrockCustomModelBaseId: selection.awsBedrockCustomModelBaseId,
		reasoningEffort: selection.reasoningEffort, thinkingBudgetTokens: selection.thinkingBudgetTokens,
		geminiThinkingLevel: selection.geminiThinkingLevel,
	}
	return cloneConfigurationValue(Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))) as unknown as ModelProviderSelection
}


/** Resolve current global role settings once, before accepting a conversation. */
export async function resolveTaskletConfiguration(
	options: TaskletStartOptions,
	workingConfiguration: TaskWorkingConfiguration,
	roles: readonly SubagentRole[] = [],
	parentModel?: ApiHandlerModel,
): Promise<TaskletConfiguration> {
	if (typeof options.type !== "string" || !options.type.trim()) throw new Error("Tasklet type is required")
	let resolved: TaskletConfiguration
	if (options.type === "default") {
		const configuration = workingConfiguration.apiConfiguration as ApiConfiguration
		const mode = workingConfiguration.settings.mode
		const provider = (mode === "plan" ? configuration.planModeApiProvider : configuration.actModeApiProvider) ?? configuration.apiProvider
		if (!provider) throw new Error("Default tasklet requires a configured parent provider")
		const current = resolveModeConfig(configuration, mode)
		const fields = configuration as Record<string, unknown>
		const modelInfoKey = getProviderModelInfoKey(provider, mode)
		// Default follows the model actually installed on the parent, not stale
		// settings that its provider may already have resolved to another model.
		const model = parentModel ?? taskletModelMetadata(configuration, mode)
		const modelId = provider === "vscode-lm" && current.vsCodeLmModelSelector
			? stringifyVsCodeLmModelSelector(current.vsCodeLmModelSelector)
			: model.id
		resolved = {
			name: "default", modelSelection: copyModelSelection({
				provider,
				modelId,
				modelInfo: ((modelInfoKey ? fields[modelInfoKey] : undefined) ?? model.info) as ModelProviderSelection["modelInfo"],
				openAiProfileName: current.openAiProfileName,
				vsCodeLmModelSelector: current.vsCodeLmModelSelector,
				awsBedrockCustomSelected: current.awsBedrockCustomSelected,
				awsBedrockCustomModelBaseId: current.awsBedrockCustomModelBaseId,
				reasoningEffort: current.reasoningEffort as ModelProviderSelection["reasoningEffort"],
				thinkingBudgetTokens: current.thinkingBudgetTokens,
				geminiThinkingLevel: mode === "plan" ? configuration.geminiPlanModeThinkingLevel : configuration.geminiActModeThinkingLevel,
			})
		}
	} else {
		const role = roles.find((candidate) => candidate.name === options.type && candidate.enabled)
		if (!role?.modelSelection) throw new Error(`Unavailable subagent role: ${options.type}`)
		resolved = { name: role.name, modelSelection: copyModelSelection(role.modelSelection) }
	}
	taskletWorkingConfiguration(workingConfiguration, resolved)
	return resolved
}

/** Reapply durable choices with current parent credentials and authority, always in Act. */
export function taskletWorkingConfiguration(
	current: TaskWorkingConfiguration,
	resolved: TaskletConfiguration | undefined,
): TaskWorkingConfiguration {
	assertTaskletConfiguration(resolved)
	const selection = resolved.modelSelection
	const candidate = buildTaskWorkingConfigurationUpdate(current, {
		settings: { mode: "act" },
		apiConfiguration: {
			...modelProviderSelectionUpdates("plan", selection, current.apiConfiguration.planModeInferenceSpeed),
			...modelProviderSelectionUpdates("act", selection, current.apiConfiguration.actModeInferenceSpeed),
		},
	})
	const configuration = candidate.apiConfiguration as ApiConfiguration
	validateApiConfiguration(configuration, "act")
	const modelId = taskletModelMetadata(configuration, "act").id
	if (modelId !== selection.modelId) {
		throw new Error(`Tasklet model ${selection.modelId} is unavailable for provider ${selection.provider} (resolved ${modelId}).`)
	}
	return candidate
}
/** Provider validation may allocate resources; metadata probes never own a live runtime. */
function taskletModelMetadata(configuration: ApiConfiguration, mode: Mode): ApiHandlerModel {
	const provider = (mode === "plan" ? configuration.planModeApiProvider : configuration.actModeApiProvider) ?? configuration.apiProvider
	// Metadata needs one provider instance, not buildApiHandler's possible
	// second construction for thinking-budget clipping.
	const handler = createRegistryHandler({ ...configuration, apiProvider: provider }, mode) as ApiHandler & { dispose?: () => void }
	try {
		return handler.getModel()
	} finally {
		handler.dispose?.()
	}
}
