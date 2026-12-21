/**
 * Tests for ChatView component exit and cleanup behavior
 *
 * These tests verify that when the user exits (via shutdown event or other means),
 * the input field is properly hidden before the app terminates.
 */

import { DiracMessageType, TaskStatus, UIActionButtonType } from "@shared/ExtensionMessage"
import { DiracAskResponse } from "@shared/WebviewMessage"
import { Text } from "ink"
import { render } from "ink-testing-library"
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QUOTES } from "@/shared/quotes"
import { version as CLI_VERSION } from "../../package.json"
import { useTaskContext, useTaskState } from "../context/TaskContext"
import { useIsSpinnerActive } from "../hooks/useStateSubscriber"
import { ChatView } from "./ChatView"

const capturedInput = vi.hoisted(() => ({ handler: null as ((input: string, key: import("ink").Key) => void) | null }))
vi.mock("ink", async (importOriginal) => {
	const actual = await importOriginal<typeof import("ink")>()
	return {
		...actual,
		useInput: (handler: (input: string, key: import("ink").Key) => void) => {
			capturedInput.handler = handler
		},
	}
})

let forceRuntimeProcessing = false
vi.mock("../hooks/useChatTask", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../hooks/useChatTask")>()
	return {
		useChatTask: (props: Parameters<typeof actual.useChatTask>[0]) => {
			const state = actual.useChatTask(props)
			return { ...state, isProcessing: forceRuntimeProcessing || state.isProcessing }
		},
	}
})

type ChatInputProps = Parameters<typeof import("../hooks/useChatInputHandler").useChatInputHandler>[0]
let latestChatInputProps: ChatInputProps
vi.mock("../hooks/useChatInputHandler", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../hooks/useChatInputHandler")>()
	return {
		useChatInputHandler: (props: ChatInputProps) => {
			latestChatInputProps = props
			return actual.useChatInputHandler(props)
		},
	}
})

// Helper to wait for async state updates
const delay = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))

// Type for our exit mock function
type ExitMockFn = ReturnType<typeof vi.fn> & (() => void)

// Track shutdown event state
const shutdownMockState = {
	listeners: [] as Array<() => void>,
	fire: () => {
		shutdownMockState.listeners.forEach((listener) => listener())
	},
	reset: () => {
		shutdownMockState.listeners = []
	},
}

vi.mock("ink-picture", () => ({
	TerminalInfoProvider: ({ children }: any) => children,
}))

// Mock the CLI shutdownEvent
vi.mock("../utils/shutdown", () => ({
	shutdownEvent: {
		event: (listener: () => void) => {
			shutdownMockState.listeners.push(listener)
			return {
				dispose: () => {
					const idx = shutdownMockState.listeners.indexOf(listener)
					if (idx >= 0) shutdownMockState.listeners.splice(idx, 1)
				},
			}
		},
		fire: () => shutdownMockState.fire(),
	},
}))

// Mock TaskContext
vi.mock("../context/TaskContext", () => ({
	useTaskState: vi.fn(() => ({
		diracMessages: [],
		mode: "act",
	})),
	useTaskContext: vi.fn(() => ({
		displayMessages: [],
		observationEpoch: 0,
		appendLocalObservation: vi.fn(),
		controller: null,
		setLastError: vi.fn(),
	})),
}))

// Mock useIsSpinnerActive hook
vi.mock("../hooks/useStateSubscriber", () => ({
	useIsSpinnerActive: vi.fn(() => ({
		isActive: false,
		startTime: null,
	})),
}))

// Mock StateManager
vi.mock("@/core/storage/StateManager", () => ({
	StateManager: {
		get: vi.fn(() => ({
			subscribe: vi.fn(() => () => { }),
			getApiConfiguration: () => ({}),
			getGlobalSettingsKey: vi.fn((key: string) => {
				if (key === "mode") return "act"
				if (key === "yoloModeToggled") return false
				if (key === "actModeApiModelId") return "claude-sonnet-4-20250514"
				return null
			}),
			setGlobalState: vi.fn(),
		})),
	},
}))

// Mock child components that aren't under test
vi.mock("./ActionButtons", () => ({
	ActionButtons: () => React.createElement(Text, null, "ActionButtons"),
	getButtonConfig: vi.fn(() => ({ enableButtons: false })),
}))

vi.mock("./AsciiMotionCli", () => ({
	AsciiMotionCli: () => React.createElement(Text, null, "AsciiMotion"),
	StaticRobotFrame: () => React.createElement(Text, null, "StaticRobot"),
}))

vi.mock("./ChatMessage", () => ({
	ChatMessage: ({ message }: { message?: { ts?: number } }) => React.createElement(Text, null, `Message: ${message?.ts}`),
}))

vi.mock("./FileMentionMenu", () => ({
	FileMentionMenu: () => React.createElement(Text, null, "FileMentionMenu"),
}))

vi.mock("./HighlightedInput", () => ({
	HighlightedInput: ({ text }: { text?: string }) => React.createElement(Text, null, `Input: ${text}`),
}))

vi.mock("./HistoryPanelContent", () => ({
	HistoryPanelContent: () => React.createElement(Text, null, "HistoryPanel"),
}))

vi.mock("./SettingsPanelContent", () => ({
	SettingsPanelContent: () => React.createElement(Text, null, "SettingsPanel"),
}))

vi.mock("./SlashCommandMenu", () => ({
	SlashCommandMenu: () => React.createElement(Text, null, "SlashMenu"),
}))

vi.mock("./ThinkingIndicator", () => ({
	ThinkingIndicator: () => React.createElement(Text, null, "ThinkingIndicator"),
}))

// Mock utility functions
vi.mock("../utils/file-search", () => ({
	checkAndWarnRipgrepMissing: vi.fn(() => false),
	extractMentionQuery: vi.fn(() => ({ inMentionMode: false, query: "", atIndex: -1 })),
	getRipgrepInstallInstructions: vi.fn(() => "brew install ripgrep"),
	insertMention: vi.fn((text: string) => text),
	searchWorkspaceFiles: vi.fn(async () => []),
}))

vi.mock("../utils/slash-commands", () => ({
	executeStandaloneLocalSlashCommand: vi.fn(() => false),
	extractSlashQuery: vi.fn(() => ({ inSlashMode: false, query: "", slashIndex: -1 })),
	filterCommands: vi.fn(() => []),
	insertSlashCommand: vi.fn((text: string) => text),
	sortCommandsWorkflowsFirst: vi.fn((cmds: unknown[]) => cmds),
	mergeCliSlashCommands: vi.fn((commands: unknown[]) => commands),
}))

vi.mock("../utils/input", () => ({
	isMouseEscapeSequence: vi.fn(() => false),
	isTerminalResponseSequence: vi.fn(() => false),
}))

vi.mock("../utils/parser", () => ({
	jsonParseSafe: vi.fn((_text: string, defaultValue: unknown) => defaultValue),
	parseImagesFromInput: vi.fn((text: string) => ({ prompt: text, imagePaths: [] })),
	processImagePaths: vi.fn(async (images: string[]) => images),
}))

vi.mock("../utils/display", () => ({
	centerText: vi.fn((text: string) => text),
	createContextBar: vi.fn(() => ({ filled: "", empty: "" })),
	setTerminalTitle: vi.fn(),
}))

vi.mock("../utils/cursor", () => ({
	moveCursorUp: vi.fn((_text: string, pos: number) => pos),
	moveCursorDown: vi.fn((_text: string, pos: number) => pos),
}))

vi.mock("@/core/controller/slash/getAvailableSlashCommands", () => ({
	getAvailableSlashCommands: vi.fn(async () => ({ commands: [] })),
}))

vi.mock("@/core/controller/task/showTaskWithId", () => ({
	showTaskWithId: vi.fn(async () => { }),
}))

vi.mock("@shared/getApiMetrics", () => ({
	getApiMetrics: vi.fn(() => ({
		totalTokensIn: 0,
		totalTokensOut: 0,
		totalCost: 0,
		cacheHitRate: 0,
	})),
	getLastApiReqTotalTokens: vi.fn(() => 0),
}))

vi.mock("child_process", () => ({
	exec: vi.fn(),
	execFile: vi.fn(),
	execSync: vi.fn(() => "main"),
}))

// Mock telemetry service to prevent HostProvider errors in shutdown handler
vi.mock("@/services/telemetry", () => ({
	telemetryService: {
		captureHostEvent: vi.fn(),
	},
}))

// Helper to create a typed mock for onExit
const createExitMock = (): ExitMockFn => vi.fn() as ExitMockFn

describe("ChatView approve-all shortcut", () => {
	beforeEach(() => vi.clearAllMocks())
	afterEach(() => vi.restoreAllMocks())

	it("commits disable and re-enable to the active task before persisting and publishing", async () => {
		const { StateManager } = await import("@/core/storage/StateManager")
		const stateManager = StateManager.get()
		let enabled = true
		const applyWorkingConfigurationUpdate = vi.fn(async (patch, persist) => {
			expect(stateManager.setGlobalState).toHaveBeenCalledTimes(enabled ? 0 : 1)
			await persist()
			enabled = patch.settings.autoApproveAllToggled
		})
		const controller = {
			getPromptHistory: vi.fn(async () => []),
			task: { getWorkingConfiguration: () => ({ settings: { autoApproveAllToggled: enabled } }), applyWorkingConfigurationUpdate },
			postStateToWebview: vi.fn(async () => { }),
		}
		vi.spyOn(StateManager, "get").mockReturnValue(stateManager)
		const view = render(<ChatView controller={controller} />)
		await delay()
		await Promise.all([latestChatInputProps.toggleAutoApproveAll(), latestChatInputProps.toggleAutoApproveAll()])
		expect(enabled).toBe(true)
		expect(applyWorkingConfigurationUpdate.mock.calls.map(([patch]) => patch.settings.autoApproveAllToggled)).toEqual([false, true])
		expect(stateManager.setGlobalState).toHaveBeenNthCalledWith(1, "autoApproveAllToggled", false)
		expect(stateManager.setGlobalState).toHaveBeenNthCalledWith(2, "autoApproveAllToggled", true)
		expect(controller.postStateToWebview).toHaveBeenCalledTimes(2)
		view.unmount()
	})

	it("does not persist or publish a rejected active-task update", async () => {
		const { StateManager } = await import("@/core/storage/StateManager")
		const stateManager = StateManager.get()
		vi.spyOn(StateManager, "get").mockReturnValue(stateManager)
		const controller = {
			getPromptHistory: vi.fn(async () => []),
			task: {
				getWorkingConfiguration: () => ({ settings: { autoApproveAllToggled: false } }),
				applyWorkingConfigurationUpdate: vi.fn().mockRejectedValue(new Error("configuration rejected")),
			},
			postStateToWebview: vi.fn(),
		}
		const view = render(<ChatView controller={controller} />)
		await delay()
		const setLastError = vi.mocked(useTaskContext).mock.results.at(-1)!.value.setLastError
		const frameBefore = view.lastFrame()
		await latestChatInputProps.toggleAutoApproveAll()
		expect(stateManager.setGlobalState).not.toHaveBeenCalled()
		expect(controller.postStateToWebview).not.toHaveBeenCalled()
		expect(setLastError).toHaveBeenCalledWith("configuration rejected")
		expect(view.lastFrame()).toEqual(frameBefore)
		view.unmount()
	})
})

describe("ChatView Exit and Cleanup", () => {
	let mockOnExit: ExitMockFn

	beforeEach(() => {
		vi.clearAllMocks()
		shutdownMockState.reset()
		mockOnExit = createExitMock()
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	describe("Initial render state", () => {
		it("should render with input field, footer, and mode toggle visible", () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)
			const frame = lastFrame() || ""

			// Input field visible
			expect(frame).toContain("Input:")
			// Footer with help text
			expect(frame).toContain("@ files")
			expect(frame).toContain("/ commands")
			// Mode toggle
			expect(frame).toContain("Tab mode")
			expect(frame).toContain("● Act")
			const logoIndex = frame.indexOf("AsciiMotion")
			const quoteIndex = frame.indexOf(`“${QUOTES[0]}”`)
			const questionIndex = frame.indexOf(`Questions about Dirac? Query the code (v${CLI_VERSION})`)
			expect(quoteIndex).toBeGreaterThan(logoIndex)
			expect(questionIndex).toBeGreaterThan(quoteIndex)
		})
	})

	describe("Shutdown event handling", () => {
		it("should subscribe on mount and unsubscribe on unmount", () => {
			const { unmount } = render(<ChatView onExit={mockOnExit} />)
			expect(shutdownMockState.listeners.length).toBe(1)

			unmount()
			expect(shutdownMockState.listeners.length).toBe(0)
		})

		it("should hide input when shutdown event fires", async () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)

			// Input should be visible initially
			expect(lastFrame()).toContain("Input:")

			// Fire shutdown event (simulates Ctrl+C)
			shutdownMockState.fire()
			await delay()

			// Input should be hidden after shutdown
			expect(lastFrame()).not.toContain("Input:")
		})

		it("should preserve footer when shutdown event fires", async () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)

			// Footer should be visible initially
			expect(lastFrame()).toContain("@ files")

			// Fire shutdown event
			shutdownMockState.fire()
			await delay()

			// Footer should still be present (only input is hidden)
			expect(lastFrame()).toContain("@ files")
		})
	})

	describe("Edge cases", () => {
		it("should handle shutdown event when onExit prop is undefined", async () => {
			const { lastFrame } = render(<ChatView />)

			// Fire shutdown event
			shutdownMockState.fire()
			await delay()

			// Should not throw, UI should still hide
			expect(lastFrame()).not.toContain("Input:")
		})

		it("should handle multiple shutdown events gracefully", async () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)

			// Fire multiple shutdown events
			shutdownMockState.fire()
			shutdownMockState.fire()
			shutdownMockState.fire()

			await delay()

			// UI should still hide properly
			expect(lastFrame()).not.toContain("Input:")
		})
	})
})

describe("ChatView UI State During Exit", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		shutdownMockState.reset()
	})

	it("should preserve static content and footer, only hide input during exit", async () => {
		const onExit = createExitMock()
		const { lastFrame } = render(<ChatView onExit={onExit} />)

		// Footer keeps shortcuts visible without advertising disabled settings.
		expect(lastFrame()).toContain("@ files")
		expect(lastFrame()).toContain(`Questions about Dirac? Query the code (v${CLI_VERSION}) directly using /askDirac`)
		expect(lastFrame()).toContain("Input:")

		// Fire shutdown event
		shutdownMockState.fire()
		await delay()

		const frameAfter = lastFrame()

		// Static content should still be present
		expect(frameAfter).toContain(`Questions about Dirac? Query the code (v${CLI_VERSION}) directly using /askDirac`)
		// Footer should still be present (only input is hidden)
		expect(frameAfter).toContain("@ files")
		// Input should be hidden
		expect(frameAfter).not.toContain("Input:")
	})
})
describe("ChatView conversation follow-ups", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		shutdownMockState.reset()
	})

	it.each([
		TaskStatus.COMPLETED,
		TaskStatus.CANCELLED,
		TaskStatus.IDLE,
	])("submits input to the existing %s conversation rather than starting a new task", async (taskStatus) => {
		const task = {
			taskId: "original-task",
			getWorkingConfiguration: () => ({ apiConfiguration: {} }),
			canAcceptSteeringMessage: () => false,
			submitCardResponse: vi.fn(async () => undefined),
		}
		const controller = {
			task,
			getPromptHistory: vi.fn(async () => []),
			initTask: vi.fn(),
			prepareTaskForFollowUp: vi.fn(async () => task),
		}
		vi.mocked(useTaskState).mockReturnValue({ diracMessages: [], mode: "act", taskStatus } as any)
		vi.mocked(useTaskContext).mockReturnValue({
			displayMessages: vi.mocked(useTaskState)().diracMessages ?? [],
			observationEpoch: 0,
			appendLocalObservation: vi.fn(),
			controller,
			setLastError: vi.fn(),
		} as any)
		const { unmount } = render(<ChatView controller={controller} />)
		await latestChatInputProps.handleSubmit("follow up using prior context", [])
		expect(controller.prepareTaskForFollowUp).toHaveBeenCalledOnce()
		expect(task.submitCardResponse).toHaveBeenCalledWith(
			"",
			DiracAskResponse.MESSAGE,
			"follow up using prior context",
			undefined,
		)
		expect(controller.initTask).not.toHaveBeenCalled()
		unmount()
	})

	it.each([
		UIActionButtonType.APPROVE,
		UIActionButtonType.PROCEED,
		UIActionButtonType.RETRY,
	])("routes the cancelled task's %s action as lifecycle input to the restored task", async (action) => {
		const oldTask = {
			taskId: "saved-task",
			getWorkingConfiguration: () => ({ apiConfiguration: {} }),
			canAcceptSteeringMessage: () => false,
			submitCardResponse: vi.fn(),
		}
		const restored = { taskId: "saved-task", submitCardResponse: vi.fn(async () => undefined) }
		const controller = {
			task: oldTask,
			getPromptHistory: vi.fn(async () => []),
			initTask: vi.fn(),
			prepareTaskForFollowUp: vi.fn(async () => restored),
		}
		vi.mocked(useTaskState).mockReturnValue({
			diracMessages: [],
			mode: "act",
			taskStatus: TaskStatus.CANCELLED,
			uiActionState: {
				globalButtons: [{ label: "Resume", action, primary: true }],
				cardButtons: [],
				sendingDisabled: false,
			},
		} as any)
		vi.mocked(useTaskContext).mockReturnValue({
			displayMessages: vi.mocked(useTaskState)().diracMessages ?? [],
			observationEpoch: 0,
			appendLocalObservation: vi.fn(),
			controller,
			setLastError: vi.fn(),
		} as any)
		const { unmount } = render(<ChatView controller={controller} />)
		await latestChatInputProps.handleButtonAction(action, true)
		expect(controller.prepareTaskForFollowUp).toHaveBeenCalledOnce()
		expect(restored.submitCardResponse).toHaveBeenCalledExactlyOnceWith("", DiracAskResponse.MESSAGE, undefined, undefined)
		expect(oldTask.submitCardResponse).not.toHaveBeenCalled()
		expect(controller.initTask).not.toHaveBeenCalled()
		unmount()
	})

	it("submits a reopened completed chat to the restored backing task", async () => {
		const oldTask = {
			taskId: "saved-task",
			getWorkingConfiguration: () => ({ apiConfiguration: {} }),
			canAcceptSteeringMessage: () => false,
			submitCardResponse: vi.fn(),
		}
		const restored = { taskId: "saved-task", submitCardResponse: vi.fn(async () => undefined) }
		const controller = {
			task: oldTask,
			getPromptHistory: vi.fn(async () => []),
			initTask: vi.fn(),
			prepareTaskForFollowUp: vi.fn(async () => restored),
		}
		vi.mocked(useTaskState).mockReturnValue({ diracMessages: [], mode: "act", taskStatus: TaskStatus.COMPLETED } as any)
		vi.mocked(useTaskContext).mockReturnValue({
			displayMessages: vi.mocked(useTaskState)().diracMessages ?? [],
			observationEpoch: 0,
			appendLocalObservation: vi.fn(),
			controller,
			setLastError: vi.fn(),
		} as any)
		const { unmount } = render(<ChatView controller={controller} />)
		await latestChatInputProps.handleSubmit("continue tomorrow", ["image.png"])
		expect(restored.submitCardResponse).toHaveBeenCalledWith("", DiracAskResponse.MESSAGE, "continue tomorrow", ["image.png"])
		expect(oldTask.submitCardResponse).not.toHaveBeenCalled()
		expect(controller.initTask).not.toHaveBeenCalled()
		unmount()
	})

	it("starts a task only when there is no active conversation", async () => {
		const controller = { getPromptHistory: vi.fn(async () => []), initTask: vi.fn(async () => undefined) }
		vi.mocked(useTaskState).mockReturnValue({ diracMessages: [], mode: "act", taskStatus: TaskStatus.IDLE } as any)
		vi.mocked(useTaskContext).mockReturnValue({
			displayMessages: vi.mocked(useTaskState)().diracMessages ?? [],
			observationEpoch: 0,
			appendLocalObservation: vi.fn(),
			controller,
			setLastError: vi.fn(),
		} as any)
		const { unmount } = render(<ChatView controller={controller} />)
		await latestChatInputProps.handleSubmit("new conversation", [])
		expect(controller.initTask).toHaveBeenCalledWith("new conversation", undefined)
		unmount()
	})
})

describe("ChatView active input", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		shutdownMockState.reset()
		forceRuntimeProcessing = false
		vi.mocked(useIsSpinnerActive).mockReturnValue({ isActive: false, startTime: undefined })
	})

	function activeChat(overrides: Record<string, unknown> = {}) {
		const task = {
			taskId: "sleeping-root",
			getWorkingConfiguration: () => ({ apiConfiguration: {} }),
			canAcceptSteeringMessage: vi.fn(() => true),
			enqueueSteeringMessage: vi.fn(async (_text: string): Promise<void> => undefined),
			submitCardResponse: vi.fn(async (): Promise<void> => undefined),
		}
		const controller = {
			task,
			getPromptHistory: vi.fn(async () => []),
			prepareTaskForFollowUp: vi.fn(),
			initTask: vi.fn(),
			sendGoalMessage: vi.fn(async () => undefined),
		}
		const setLastError = vi.fn()
		vi.mocked(useTaskState).mockReturnValue({
			diracMessages: [],
			mode: "act",
			taskStatus: TaskStatus.EXECUTING_TOOL,
			...overrides,
		} as any)
		vi.mocked(useTaskContext).mockReturnValue({
			displayMessages: vi.mocked(useTaskState)().diracMessages ?? [],
			observationEpoch: 0,
			appendLocalObservation: vi.fn(),
			controller,
			setLastError,
		} as any)
		return { task, controller, setLastError }
	}

	it("shows ordinary task controls and the steering hint when the host clears a Goal", () => {
		const { controller } = activeChat({ goal: null })
		const app = render(<ChatView controller={controller} />)
		try {
			expect(app.lastFrame()).not.toMatch(/\(Goal\)|Ctrl\+G details/)
			expect(app.lastFrame()).toContain("(steer)")
			expect(app.lastFrame()).toContain("@ files")
		} finally {
			app.unmount()
		}
	})

	it.each([
		["/agent", false],
		["/agents", false],
		["/agent", true],
		["/agents", true],
	] as const)("rejects attachments for local %s without answering an interaction (%s)", async (command, pendingApproval) => {
		const card = {
			id: "approval",
			ts: 1,
			content: {
				type: DiracMessageType.CARD,
				card: { status: "pending", toolName: "execute_command", content: "command", requireApproval: true },
			},
		}
		const { task, controller, setLastError } = activeChat({
			diracMessages: pendingApproval ? [card] : [],
			uiActionState: { activeCardId: pendingApproval ? card.id : undefined, globalButtons: [], cardButtons: [] },
		})
		const app = render(<ChatView controller={controller} />)
		try {
			const draft = `"image.png" ${command}`
			latestChatInputProps.setTextInput(draft)
			await delay()
			await latestChatInputProps.handleSubmit(command, ["image.png"])
			expect(task.submitCardResponse).not.toHaveBeenCalled()
			expect(controller.initTask).not.toHaveBeenCalled()
			expect(controller.prepareTaskForFollowUp).not.toHaveBeenCalled()
			expect(latestChatInputProps.textInputRef.current).toBe(draft)
			expect(setLastError).toHaveBeenLastCalledWith(expect.stringContaining(`${command} is a local command`))
		} finally {
			app.unmount()
		}
	})

	it("routes Enter through the input handler while the ordinary root is sleeping and processing", async () => {
		forceRuntimeProcessing = true
		vi.mocked(useIsSpinnerActive).mockReturnValue({ isActive: true, startTime: undefined })
		const { task, controller } = activeChat()
		const app = render(<ChatView controller={controller} />)
		latestChatInputProps.setTextInput("wake up with this user text")
		latestChatInputProps.setCursorPos(27)
		await delay()
		capturedInput.handler!("\r", { return: true } as import("ink").Key)
		await delay()
		expect(task.enqueueSteeringMessage).toHaveBeenCalledExactlyOnceWith("wake up with this user text")
		expect(task.submitCardResponse).not.toHaveBeenCalled()
		expect(controller.prepareTaskForFollowUp).not.toHaveBeenCalled()
		expect(controller.initTask).not.toHaveBeenCalled()
		app.unmount()
	})

	it("expands pasted input and forwards images on the active root", async () => {
		const { task, controller } = activeChat()
		const app = render(<ChatView controller={controller} />)
		latestChatInputProps.setPastedTexts(new Map([[1, "actual pasted guidance"]]))
		await delay()
		await latestChatInputProps.handleSubmit("[Pasted text #1 +2 lines]", ["image.png"])
		expect(task.submitCardResponse).toHaveBeenCalledWith("", DiracAskResponse.MESSAGE, "actual pasted guidance", [
			"image.png",
		])
		expect(task.enqueueSteeringMessage).not.toHaveBeenCalled()
		expect(controller.prepareTaskForFollowUp).not.toHaveBeenCalled()
		app.unmount()
	})

	it("blocks duplicate in-flight input and accepts another message after settlement", async () => {
		const { task, controller } = activeChat()
		let release!: () => void
		task.enqueueSteeringMessage.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					release = resolve
				}),
		)
		const app = render(<ChatView controller={controller} />)
		const first = latestChatInputProps.handleSubmit("first", [])
		await delay()
		await latestChatInputProps.handleSubmit("duplicate", [])
		expect(task.enqueueSteeringMessage).toHaveBeenCalledTimes(1)
		release()
		await first
		await latestChatInputProps.handleSubmit("second", [])
		expect(task.enqueueSteeringMessage.mock.calls).toEqual([["first"], ["second"]])
		app.unmount()
	})

	it("releases the submission latch after failure without clearing input", async () => {
		const { task, controller, setLastError } = activeChat()
		task.enqueueSteeringMessage.mockRejectedValueOnce(new Error("queue failed"))
		const app = render(<ChatView controller={controller} />)
		latestChatInputProps.setTextInput("keep my input")
		await delay()
		await latestChatInputProps.handleSubmit("keep my input", [])
		expect(latestChatInputProps.textInputRef.current).toBe("keep my input")
		expect(setLastError).toHaveBeenLastCalledWith(expect.stringContaining("queue failed"))
		await latestChatInputProps.handleSubmit("retry", [])
		expect(task.enqueueSteeringMessage).toHaveBeenCalledTimes(2)
		app.unmount()
	})

	it("does not bypass runtime guards when the task cannot accept steering", async () => {
		forceRuntimeProcessing = true
		const { task, controller } = activeChat()
		task.canAcceptSteeringMessage.mockReturnValue(false)
		const app = render(<ChatView controller={controller} />)
		await latestChatInputProps.handleSubmit("not accepted", [])
		expect(task.submitCardResponse).not.toHaveBeenCalled()
		expect(task.enqueueSteeringMessage).not.toHaveBeenCalled()
		expect(controller.prepareTaskForFollowUp).not.toHaveBeenCalled()
		app.unmount()
	})

	it.each([false, true])("routes Goal guidance or an actual shared root interaction (interaction: %s)", async (interaction) => {
		const card = {
			id: "goal-interaction",
			ts: 1,
			content: {
				type: DiracMessageType.CARD,
				card: {
					status: "pending",
					toolName: "execute_command",
					content: "question",
					requireFeedback: true,
				},
			},
		}
		const { task, controller } = activeChat({
			goal: { id: "goal", status: "waiting" },
			diracMessages: interaction ? [card] : [],
			uiActionState: { activeCardId: interaction ? card.id : undefined, globalButtons: [], cardButtons: [] },
		})
		const app = render(<ChatView controller={controller} />)
		await latestChatInputProps.handleSubmit("goal guidance", [])
		if (interaction) {
			expect(task.submitCardResponse).toHaveBeenCalledWith(
				card.id,
				DiracAskResponse.MESSAGE,
				"goal guidance",
				undefined,
				undefined,
				undefined,
				undefined,
			)
			expect(controller.sendGoalMessage).not.toHaveBeenCalled()
		} else {
			expect(controller.sendGoalMessage).toHaveBeenCalledWith("goal", "goal guidance")
			expect(task.submitCardResponse).not.toHaveBeenCalled()
		}
		app.unmount()
	})

	it.each([
		["y", DiracAskResponse.APPROVE],
		["n", DiracAskResponse.REJECT],
	] as const)("routes %s only from an empty draft on a file approval with a preview action", async (key, decision) => {
		const card = {
			id: "file-approval",
			status: "waiting_for_input",
			requireApproval: true,
			actions: ["approve", "reject", "view"].map((value) => ({ label: value, value })),
		}
		const { task, controller } = activeChat({
			diracMessages: [{ id: card.id, ts: 1, content: { type: DiracMessageType.CARD, card } }],
			uiActionState: { activeCardId: card.id, globalButtons: [], cardButtons: [] },
		})
		const app = render(<ChatView controller={controller} />)
		try {
			expect(latestChatInputProps.handleAskShortcuts(key, {}, "draft")).toBe(false)
			expect(latestChatInputProps.handleAskShortcuts(key, {}, "")).toBe(true)
			await delay()
			expect(task.submitCardResponse).toHaveBeenCalledExactlyOnceWith(
				card.id, decision, undefined, undefined, undefined, undefined, undefined,
			)
			expect(task.enqueueSteeringMessage).not.toHaveBeenCalled()
		} finally {
			app.unmount()
		}
	})

	it.each([
		["1", DiracAskResponse.APPROVE, "approve"],
		["2", DiracAskResponse.APPROVE, "allow-network"],
		["3", DiracAskResponse.APPROVE, "allow-files"],
		["4", DiracAskResponse.REJECT, "reject"],
	])("routes command shortcut %s with its exact typed choice", async (shortcut, responseType, choiceId) => {
		const card = {
			id: "command-approval",
			ts: 1,
			content: {
				type: DiracMessageType.CARD,
				card: {
					id: "command-approval",
					status: "waiting_for_input",
					requireApproval: true,
					commandApprovalChoices: [
						{ id: "approve", label: "Approve this command" },
						{ id: "allow-network", label: "Approve + allow network access for this task" },
						{ id: "allow-files", label: "Approve + allow file writes for this task" },
						{ id: "reject", label: "Reject" },
					],
				},
			},
		}
		const { task, controller } = activeChat({
			diracMessages: [card],
			uiActionState: { activeCardId: card.id, globalButtons: [], cardButtons: [] },
		})
		const app = render(<ChatView controller={controller} />)
		expect(latestChatInputProps.handleAskShortcuts("5", {}, "")).toBe(false)
		latestChatInputProps.setTextInput("Unrelated composer draft")
		await delay()
		expect(latestChatInputProps.handleAskShortcuts(shortcut, {}, "draft")).toBe(false)
		expect(latestChatInputProps.handleAskShortcuts(shortcut, {}, "")).toBe(true)
		await delay()
		expect(task.submitCardResponse).toHaveBeenCalledExactlyOnceWith(
			card.id, responseType, undefined, undefined, undefined, undefined, choiceId,
		)
		expect(latestChatInputProps.textInputRef.current).toBe("Unrelated composer draft")
		await latestChatInputProps.handleSubmit("Unrelated composer draft", [])
		expect(task.enqueueSteeringMessage).toHaveBeenCalledExactlyOnceWith("Unrelated composer draft")
		expect(task.submitCardResponse).toHaveBeenCalledTimes(1)
		app.unmount()
	})

	it.each([
		[false, "yes"], [false, "no"], [false, "guidance"], [true, "yes"], [true, "no"], [true, "guidance"],
	] as const)("sends permission-wait guidance without approving or rejecting (Goal: %s, text: %s)", async (withGoal, text) => {
		const card = {
			id: "approval",
			ts: 1,
			content: {
				type: DiracMessageType.CARD,
				card: {
					status: "pending",
					toolName: "execute_command",
					content: "command",
					requireApproval: true,
				},
			},
		}
		const { task, controller } = activeChat({
			diracMessages: [card],
			goal: withGoal ? { id: "goal", status: "waiting" } : undefined,
			uiActionState: { activeCardId: card.id, globalButtons: [], cardButtons: [] },
		})
		const app = render(<ChatView controller={controller} />)
		await latestChatInputProps.handleSubmit(text, [])
		expect(task.submitCardResponse).not.toHaveBeenCalled()
		if (withGoal) expect(controller.sendGoalMessage).toHaveBeenCalledWith("goal", text)
		else expect(task.enqueueSteeringMessage).toHaveBeenCalledWith(text)
		expect(controller.prepareTaskForFollowUp).not.toHaveBeenCalled()
		app.unmount()
	})
	it("preserves edits made during permission guidance and retains failed drafts for retry", async () => {
		const card = { id: "approval", ts: 1, content: { type: DiracMessageType.CARD, card: { status: "pending", requireApproval: true } } }
		const { task, controller, setLastError } = activeChat({ diracMessages: [card], uiActionState: { activeCardId: card.id, globalButtons: [], cardButtons: [] } })
		let release!: () => void
		task.enqueueSteeringMessage.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve }))
		const app = render(<ChatView controller={controller} />)
		try {
			latestChatInputProps.setTextInput("First guidance")
			await delay()
			const sending = latestChatInputProps.handleSubmit("First guidance", [])
			latestChatInputProps.setTextInput("Edited guidance")
			await delay()
			release()
			await sending
			expect(latestChatInputProps.textInputRef.current).toBe("Edited guidance")
			task.enqueueSteeringMessage.mockRejectedValueOnce(new Error("Guidance rejected"))
			await latestChatInputProps.handleSubmit("Edited guidance", [])
			expect(latestChatInputProps.textInputRef.current).toBe("Edited guidance")
			expect(setLastError).toHaveBeenLastCalledWith(expect.stringContaining("Guidance rejected"))
			await latestChatInputProps.handleSubmit("Edited guidance", [])
			expect(task.enqueueSteeringMessage).toHaveBeenCalledTimes(3)
			expect(task.submitCardResponse).not.toHaveBeenCalled()
		} finally { app.unmount() }
	})

})
