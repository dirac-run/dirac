import { DiracMessageType, type DiracMessage } from "@shared/ExtensionMessage";
import { DiracAskResponse } from "@shared/WebviewMessage";
import { MessageStateHandler } from "@core/task/message-state";
import { StreamingMetricsManager } from "@core/task/StreamingMetricsManager";
import { attemptApiRequest } from "@core/task/TaskApiRequestAttempt";
import { TaskState } from "@core/task/TaskState";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcpSessionStatus } from "./public-types.js";
import { TaskMessageBridge } from "./taskMessageBridge.js";

vi.mock("@core/task/TaskRequestBuilder", () => ({
	buildApiRequestParams: async () => ({
		systemPrompt: "system",
		toolSnapshot: { nativeTools: [] },
		contextManagementMetadata: { truncatedConversationHistory: [] },
		providerInfo: { providerId: "anthropic", model: { id: "controlled", info: {} }, mode: "act" },
	}),
}));
vi.mock("@core/task/TaskSteering", () => ({ appendQueuedSteeringToNextApiRequest: async () => {} }));

/** Real attempt loop, retry backoff, message store, and ACP bridge; only the provider stream is scripted. */
describe("ACP status across an API retry", () => {
	let emitSessionUpdate: ReturnType<typeof vi.fn>;
	let cleanup: Array<() => void>;
	let handler: MessageStateHandler;
	let ctx: any;
	let manager: StreamingMetricsManager;
	let releaseStream: () => void;

	const status = () => emitSessionUpdate.mock.calls.map(([, update]) => update.status as string | undefined);
	const flush = async () => { await (bridge as any).messageWork; };
	let bridge: TaskMessageBridge;

	beforeEach(() => {
		vi.useFakeTimers();
		emitSessionUpdate = vi.fn().mockResolvedValue(undefined);
		const task = { messageStateHandler: undefined as any };
		bridge = new TaskMessageBridge({
			getSession: () => ({}) as any,
			getController: () => ({ task }) as any,
			requestPermission: vi.fn(),
			emitSessionUpdate,
			getClientCapabilities: () => ({}) as any,
			requestElicitation: vi.fn(),
			getWhispers: () => [],
			clearWhispers: vi.fn(),
			persistPermissionRule: vi.fn(),
		} as any);

		handler = new MessageStateHandler({ taskId: "t", ulid: "t", taskState: new TaskState(), updateTaskHistory: async (item) => [item] });
		const message: DiracMessage = { id: "req-1", ts: 1, content: { type: DiracMessageType.API_STATUS, status: {} } };
		// No task directory in this fixture, so skip disk persistence.
		handler.saveDiracMessagesAndUpdateHistory = async () => {};
		(handler as any).flushPendingWrites = async () => {};
		handler.setDiracMessages([message]);
		task.messageStateHandler = handler;
		cleanup = [];
		bridge.subscribeToTaskMessages({ task } as any, "session-1", { sessionId: "session-1", status: AcpSessionStatus.Processing, pendingToolCalls: new Map() }, vi.fn(), vi.fn(), { value: false }, cleanup);

		let attempts = 0;
		const gate = new Promise<void>((resolve) => { releaseStream = resolve; });
		const api = {
			getModel: () => ({ id: "controlled", info: { contextWindow: 1000 } }),
			shouldEstimateCost: () => false,
			async *createMessage() {
				if (++attempts === 1) throw new Error("HTTP 500");
				yield { type: "usage", inputTokens: 10, outputTokens: 1 };
				await gate;
				yield { type: "text", text: "done" };
			},
		};
		const taskState = new TaskState();
		ctx = {
			taskState, messageStateHandler: handler, requestRuntime: { api }, api,
			executionProfile: "tasklet", postStateToWebview: async () => {},
			apiConversationManager: { prepareProviderConversationDispatch: async () => ({ messages: [], options: {} }) },
			taskMessenger: {
				upsertText: async () => {},
				createCard: async () => ({ update: async () => {}, finalize: async () => {}, waitForInteraction: async () => ({ response: DiracAskResponse.APPROVE }) }),
			},
			abortTask: async () => { taskState.abort = true; },
		};
		manager = new StreamingMetricsManager(handler, 0, api as any);
	});

	afterEach(() => {
		cleanup.forEach((fn) => fn());
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it("never completes when the user cancels during backoff", async () => {
		const run = attemptApiRequest(ctx, -1, 0, false, manager).next();
		const outcome = run.then(() => "done", (error: Error) => error.message);
		await vi.advanceTimersByTimeAsync(1000); // inside the 2s backoff
		await flush();
		expect(status()).toContain("failed");
		ctx.taskState.abort = true;
		await vi.advanceTimersByTimeAsync(2000);
		await flush();
		expect(await outcome).toBe("Task instance aborted");
		expect(status()).not.toContain("completed");
	});

	it("completes only after the retried stream finishes", async () => {
		const chunks = attemptApiRequest(ctx, -1, 0, false, manager);
		const consumed = (async () => {
			for await (const chunk of chunks) {
				// The outer request loop persists usage as chunks arrive.
				if (chunk.type === "usage") await manager.updateApiReqMsgFromMetrics();
			}
		})();
		await vi.advanceTimersByTimeAsync(3000); // backoff ends; retry streams a usage chunk
		await flush();
		expect(status()).toContain("failed");
		expect(status()).not.toContain("completed");
		releaseStream();
		await vi.advanceTimersByTimeAsync(0);
		await consumed;
		await flush();
		expect(status().filter((s) => s === "completed")).toHaveLength(1);
	});
});
