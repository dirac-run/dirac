import { strict as assert } from "node:assert"
import { TranscriptIntegrityError } from "@core/api/TranscriptPrefix"
import * as modelPresets from "@core/models/modelProviderPresets"
import { DiracMessageType, TaskStatus } from "@shared/ExtensionMessage"
import { DiracAskResponse } from "@shared/WebviewMessage"
import { getApiRequestRetryDelay } from "@core/api/ApiRequestRetryPolicy"
import { MessageStateHandler } from "../message-state"
import { describe, it } from "mocha"
import sinon from "sinon"
import { StreamingMetricsManager } from "../StreamingMetricsManager"
import { attemptApiRequest } from "../TaskApiRequestAttempt"
import * as requestBuilder from "../TaskRequestBuilder"
import * as requestOutcome from "../TaskRequestOutcome"
import { TaskState } from "../TaskState"
import * as steering from "../TaskSteering"

function failingStream(error: Error) {
	return {
		[Symbol.asyncIterator]() {
			return {
				next: sinon.stub().rejects(error),
			}
		},
	}
}

function emptyStream() {
	return {
		[Symbol.asyncIterator]() {
			return {
				next: sinon.stub().resolves({ done: true, value: undefined }),
			}
		},
	}
}

describe("TaskApiRequestAttempt request runtime", () => {

	for (const cancel of [true, false]) {
		it(cancel ? "does not complete a request cancelled during backoff" : "completes only after a retried stream ends", async () => {
			const sandbox = sinon.createSandbox()
			const clock = sandbox.useFakeTimers()
			try {
				sandbox.stub(requestBuilder, "buildApiRequestParams").resolves({ systemPrompt: "system", toolSnapshot: { nativeTools: [] }, contextManagementMetadata: { truncatedConversationHistory: [] }, providerInfo: { providerId: "anthropic", model: { id: "controlled", info: {} }, mode: "act" } } as any)
				sandbox.stub(steering, "appendQueuedSteeringToNextApiRequest").resolves()
				const handler = new MessageStateHandler({ taskId: "t", ulid: "t", taskState: new TaskState(), updateTaskHistory: async (item) => [item] })
				handler.saveDiracMessagesAndUpdateHistory = async () => {}
				;(handler as any).flushPendingWrites = async () => {}
				handler.setDiracMessages([{ id: "req-1", ts: 1, content: { type: DiracMessageType.API_STATUS, status: {} } }])
				const status = () => (handler.getDiracMessages()[0].content as any).status
				let release!: () => void
				const gate = new Promise<void>((resolve) => { release = resolve })
				let attempts = 0
				const api = {
					getModel: () => ({ id: "controlled", info: { contextWindow: 1000 } }),
					shouldEstimateCost: () => false,
					async *createMessage() {
						if (++attempts === 1) throw new Error("HTTP 500")
						yield { type: "usage", inputTokens: 10, outputTokens: 1 }
						await gate
						yield { type: "text", text: "done" }
					},
				}
				const taskState = new TaskState()
				const ctx = {
					taskState, messageStateHandler: handler, requestRuntime: { api }, api, executionProfile: "tasklet", postStateToWebview: async () => {},
					apiConversationManager: { prepareProviderConversationDispatch: async () => ({ messages: [], options: {} }) },
					taskMessenger: { upsertText: async () => {}, createCard: async () => ({ update: async () => {}, finalize: async () => {}, waitForInteraction: async () => ({ response: DiracAskResponse.APPROVE }) }) },
					abortTask: async () => { taskState.abort = true },
				} as any
				const manager = new StreamingMetricsManager(handler, 0, api as any)
				const consumed = (async () => { for await (const chunk of attemptApiRequest(ctx, -1, 0, false, manager)) if (chunk.type === "usage") await manager.updateApiReqMsgFromMetrics() })()
				const outcome = consumed.then(() => "done", (error: Error) => error.message)
				const delay = getApiRequestRetryDelay(1)
				await clock.tickAsync(delay / 2)
				assert.notEqual(status().requestCompleted, true)
				if (cancel) {
					taskState.abort = true
					await clock.tickAsync(delay)
					assert.equal(await outcome, "Task instance aborted")
					assert.notEqual(status().requestCompleted, true)
				} else {
					await clock.tickAsync(delay)
					assert.equal(attempts, 2)
					assert.notEqual(status().requestCompleted, true)
					release()
					assert.equal(await outcome, "done")
					assert.equal(status().requestCompleted, true)
				}
			} finally {
				sandbox.restore()
			}
		})
	}

	for (const firstChunk of [
		{ type: "text", text: "Partial response" },
		{ type: "tool_calls", tool_call: { function: { id: "tool1", name: "write_to_file", arguments: "{}" } } },
	]) {
		it(`does not replay a request after yielding ${firstChunk.type}`, async () => {
			const sandbox = sinon.createSandbox()
			try {
				sandbox.stub(requestBuilder, "buildApiRequestParams").resolves({
					systemPrompt: "system",
					toolSnapshot: { nativeTools: [] },
					contextManagementMetadata: { truncatedConversationHistory: [] },
					providerInfo: { providerId: "anthropic", model: { id: "model", info: {} }, mode: "act" },
				} as any)
				sandbox.stub(steering, "appendQueuedSteeringToNextApiRequest").resolves()
				const retry = sandbox.stub(requestOutcome, "handleApiRequestError").resolves(true)
				const failure = new Error("connection reset after output")
				const createMessage = sandbox.stub().callsFake(async function* () {
					yield firstChunk
					throw failure
				})
				const ctx = {
					taskState: new TaskState(),
					postStateToWebview: async () => { },
					requestRuntime: { api: { createMessage } },
					apiConversationManager: { prepareProviderConversationDispatch: async () => ({ messages: [], options: {} }) },
				} as any
				const stream = attemptApiRequest(ctx, -1, 0)
				assert.deepEqual((await stream.next()).value, firstChunk)
				await assert.rejects(stream.next(), (error) => error === failure)
				sinon.assert.calledOnce(createMessage)
				sinon.assert.notCalled(retry)
			} finally {
				sandbox.restore()
			}
		})
	}

	it("reuses the exact request runtime and API handler across an automatic retry", async () => {
		const sandbox = sinon.createSandbox()
		try {
			const requestRuntime = {
				requestId: "request-1",
				workingConfiguration: { revision: 4, settings: { mode: "act" } },
				api: {
					getModel: () => ({ id: "request-model", info: {} }),
					createMessage: sandbox.stub(),
				},
			} as any
			requestRuntime.api.createMessage.onFirstCall().returns(failingStream(new Error("retry me")))
			requestRuntime.api.createMessage.onSecondCall().returns(emptyStream())

			const build = sandbox.stub(requestBuilder, "buildApiRequestParams").resolves({
				systemPrompt: "request prompt",
				toolSnapshot: { nativeTools: [{ name: "request-tool" }] },
				contextManagementMetadata: { truncatedConversationHistory: [{ role: "user", content: "request" }] },
				providerInfo: {
					providerId: "anthropic",
					model: { id: "request-model", info: {} },
					mode: "act",
				},
			} as any)
			sandbox.stub(requestOutcome, "handleApiRequestError").resolves(true)
			sandbox.stub(steering, "appendQueuedSteeringToNextApiRequest").resolves()
			sandbox.stub(modelPresets, "recordSuccessfulModelProviderPreset")
			sandbox.stub(StreamingMetricsManager.prototype, "updateApiReqMsgFromMetrics").resolves()

			const ctx = {
				requestRuntime,
				postStateToWebview: sandbox.stub().resolves(),
				messageStateHandler: { updateDiracMessage: sandbox.stub().resolves() },
				taskState: new TaskState(),
				steeringContext: {},
				apiConversationManager: {
					prepareProviderConversationDispatch: sandbox
						.stub()
						.callsFake(async ({ systemPrompt, tools, truncatedMessages }) => ({
							messages: truncatedMessages,
							options: { systemPrompt, tools },
						})),
				},
				stateManager: {},
			} as any

			const chunks = []
			for await (const chunk of attemptApiRequest(ctx, 0, 0, false)) chunks.push(chunk)

			sinon.assert.calledTwice(ctx.postStateToWebview)
			assert.equal(ctx.taskState.isWaitingForFirstChunk, false)
			assert.deepEqual(chunks, [])
			sinon.assert.calledOnce(build)
			assert.equal(build.firstCall.args[1], requestRuntime)
			sinon.assert.calledOnce(ctx.apiConversationManager.prepareProviderConversationDispatch)
			sinon.assert.calledTwice(requestRuntime.api.createMessage)
			assert.equal(requestRuntime.api.createMessage.firstCall.args[0], "request prompt")
			assert.equal(requestRuntime.api.createMessage.secondCall.args[0], "request prompt")
			assert.equal(requestRuntime.api.createMessage.firstCall.args[2][0].name, "request-tool")
			assert.equal(requestRuntime.api.createMessage.secondCall.args[2][0].name, "request-tool")
		} finally {
			sandbox.restore()
		}
	})
	for (const mutation of ["tools", "options", "provider-owned copies"] as const) {
		it(`seals retries against mutation of ${mutation}`, async () => {
			const sandbox = sinon.createSandbox()
			try {
				const request = {
					systemPrompt: "sealed",
					toolSnapshot: { nativeTools: [{ name: "original" }] },
					contextManagementMetadata: { truncatedConversationHistory: [] },
					providerInfo: { providerId: "anthropic", model: { id: "model", info: {} }, mode: "act" },
				}
				const dispatch = { messages: [{ role: "user", content: "original" }], options: { enableNativeWebSearch: false } }
				sandbox.stub(requestBuilder, "buildApiRequestParams").resolves(request as any)
				sandbox.stub(steering, "appendQueuedSteeringToNextApiRequest").resolves()
				sandbox.stub(StreamingMetricsManager.prototype, "updateApiReqMsgFromMetrics").resolves()
				sandbox.stub(requestOutcome, "handleApiRequestError").callsFake(async () => {
					if (mutation === "tools") request.toolSnapshot.nativeTools[0].name = "changed"
					if (mutation === "options") dispatch.options.enableNativeWebSearch = true
					return true
				})
				const createMessage = sandbox.stub().callsFake((_system, messages, tools, options) => {
					if (createMessage.callCount === 1) {
						if (mutation === "provider-owned copies") {
							messages[0].content = "provider mutation"
							tools[0].name = "provider mutation"
							options.enableNativeWebSearch = true
						}
						return failingStream(new Error("retry me"))
					}
					assert.equal(messages[0].content, "original")
					assert.equal(tools[0].name, "original")
					assert.equal(options.enableNativeWebSearch, false)
					return emptyStream()
				})
				const ctx = {
					taskState: new TaskState(), postStateToWebview: async () => { },
					requestRuntime: { api: { createMessage } },
					messageStateHandler: { updateDiracMessage: async () => { } },
					apiConversationManager: { prepareProviderConversationDispatch: async () => dispatch },
				} as any
				const consume = async () => { for await (const _chunk of attemptApiRequest(ctx, -1, 0)) { } }
				if (mutation === "provider-owned copies") {
					await consume()
					sinon.assert.calledTwice(createMessage)
				} else {
					await assert.rejects(consume(), TranscriptIntegrityError)
					sinon.assert.calledOnce(createMessage)
				}
			} finally {
				sandbox.restore()
			}
		})
	}

	it("publishes the waiting state before requesting a delayed first chunk", async () => {
		const sandbox = sinon.createSandbox()
		try {
			let finishFirstChunk!: (chunk: { done: true; value: undefined }) => void
			let startedReading!: () => void
			const reading = new Promise<void>((resolve) => {
				startedReading = resolve
			})
			const next = sandbox.stub().callsFake(() => {
				startedReading()
				return new Promise((resolve) => {
					finishFirstChunk = resolve
				})
			})
			sandbox.stub(requestBuilder, "buildApiRequestParams").resolves({
				systemPrompt: "system",
				toolSnapshot: { nativeTools: [] },
				contextManagementMetadata: { truncatedConversationHistory: [] },
				providerInfo: { providerId: "deepseek", model: { id: "deepseek-flash", info: {} }, mode: "plan" },
			} as any)
			sandbox.stub(steering, "appendQueuedSteeringToNextApiRequest").resolves()
			sandbox.stub(StreamingMetricsManager.prototype, "updateApiReqMsgFromMetrics").resolves()
			const taskState = new TaskState()
			taskState.status = TaskStatus.BUILDING_REQUEST
			const publish = sandbox.stub().callsFake(async () => {
				assert.equal(taskState.status, TaskStatus.WAITING_FOR_API)
				sinon.assert.notCalled(next)
			})
			const ctx = {
				taskState,
				postStateToWebview: publish,
				requestRuntime: { api: { createMessage: () => ({ [Symbol.asyncIterator]: () => ({ next }) }) } },
				apiConversationManager: { prepareProviderConversationDispatch: async () => ({ messages: [], options: {} }) },
				messageStateHandler: { updateDiracMessage: sandbox.stub().resolves() },
			} as any
			const pending = attemptApiRequest(ctx, -1, 0).next()
			await reading
			sinon.assert.calledOnce(publish)
			assert.equal(taskState.isWaitingForFirstChunk, true)
			finishFirstChunk({ done: true, value: undefined })
			await pending
			assert.equal(taskState.isWaitingForFirstChunk, false)
		} finally {
			sandbox.restore()
		}
	})
})
