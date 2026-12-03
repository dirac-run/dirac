import assert from "node:assert/strict"
import type { ChatCompletionTool } from "openai/resources/chat/completions"
import { hasPricing, internationalZAiDefaultModelId, mainlandZAiDefaultModelId } from "@/shared/api"
import type { DiracStorageMessage } from "@/shared/messages/content"
import { mockFetchForTesting } from "@/shared/net"
import type { ApiStreamChunk } from "../../transform/stream"
import { ZAiHandler } from "../zai"

const lookupTool: ChatCompletionTool = {
	type: "function",
	function: {
		name: "lookup",
		description: "Look something up",
		parameters: { type: "object", properties: {}, required: [] },
	},
}

async function captureRequest(
	options: ConstructorParameters<typeof ZAiHandler>[0],
	messages: DiracStorageMessage[] = [{ role: "user", content: "hello" }],
	tools?: ChatCompletionTool[],
	responseChunks: Record<string, unknown>[] = [{ choices: [] }],
) {
	let request: Record<string, any> | undefined
	let url: string | undefined
	const chunks: ApiStreamChunk[] = []
	await mockFetchForTesting(async (input, init) => {
		url = String(input)
		request = JSON.parse(init!.body as string)
		const data = responseChunks.map((chunk) => `data: ${JSON.stringify({
			id: "completion-1", model: "glm-5.4", ...chunk,
		})}\n\n`).join("")
		return new Response(`${data}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
	}, async () => {
		const handler = new ZAiHandler({ zaiApiKey: "test-key", disableRetries: true, apiModelId: "glm-5.4", ...options })
		for await (const chunk of handler.createMessage("system", messages, tools)) chunks.push(chunk)
	})
	assert.ok(request)
	return { request, url, chunks }
}

describe("ZAiHandler GLM-5.4", () => {
	it("registers both regions without changing defaults or assigning RMB prices as USD", () => {
		assert.equal(internationalZAiDefaultModelId, "glm-5.2")
		assert.equal(mainlandZAiDefaultModelId, "glm-5.2")
		for (const zaiApiLine of [undefined, "china"]) {
			assert.equal(new ZAiHandler({ zaiApiLine }).getModel().id, "glm-5.2")
			assert.equal(new ZAiHandler({ zaiApiLine, apiModelId: "unknown" }).getModel().id, "glm-5.2")
			const { id, info } = new ZAiHandler({ zaiApiLine, apiModelId: "glm-5.4" }).getModel()
			assert.equal(id, "glm-5.4")
			assert.equal(info.contextWindow, 1_000_000)
			assert.equal(info.maxTokens, 128_000)
			assert.equal(info.supportsImages, true)
			assert.equal(info.supportsTools, true)
			assert.equal(info.supportsReasoning, true)
			assert.equal(info.thinkingAlwaysOn, true)
			assert.equal(info.supportsReasoningEffort, true)
			assert.deepEqual(info.reasoningEffortOptions, ["low", "high", "max"])
			assert.equal(info.defaultReasoningEffort, "max")
			assert.equal(info.supportsPromptCache, true)
			assert.equal(info.temperature, 1)
			assert.equal(hasPricing(info), zaiApiLine !== "china")
			assert.equal(info.inputPrice, zaiApiLine === "china" ? undefined : 1.4)
			assert.equal(info.cacheReadsPrice, zaiApiLine === "china" ? undefined : 0.26)
			assert.equal(info.outputPrice, zaiApiLine === "china" ? undefined : 4.4)
		}
	})

	for (const zaiApiLine of [undefined, "china"]) {
		for (const [reasoningEffort, expected] of [
			[undefined, "max"], ["low", "low"], ["high", "high"], ["max", "max"],
			["medium", "max"], ["none", "max"], ["xhigh", "max"],
		] as const) {
			it(`sends ${reasoningEffort ?? "default"} as ${expected} on ${zaiApiLine ?? "international"} direct API`, async () => {
				const { request, url } = await captureRequest({ zaiApiLine, reasoningEffort })
				const host = zaiApiLine === "china" ? "open.bigmodel.cn" : "api.z.ai"
				assert.equal(url, `https://${host}/api/paas/v4/chat/completions`)
				assert.equal(request.model, "glm-5.4")
				assert.equal(request.max_tokens, 128_000)
				assert.equal(request.temperature, 1)
				assert.equal(request.reasoning_effort, expected)
				assert.deepEqual(request.thinking, { type: "enabled", clear_thinking: false })
				assert.equal(request.stream, true)
				assert.equal(request.tool_stream, true)
				assert.deepEqual(request.stream_options, { include_usage: true })
			})
		}
	}

	it("replays reasoning in order with native tool calls, results, and images", async () => {
		const { request } = await captureRequest({}, [
			{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "abc" } }] },
			{
				role: "assistant", content: [
					{ type: "thinking", thinking: "inspect the image\nthen look it up", signature: "" },
					{ type: "text", text: "checking" },
					{ type: "tool_use", id: "lookup-1", name: "lookup", input: {} },
				],
			},
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "lookup-1", content: "result" }] },
			{
				role: "assistant", content: [
					{ type: "thinking", thinking: "verified result", signature: "" },
					{ type: "text", text: "answer" },
				],
			},
			{ role: "user", content: "continue" },
		], [lookupTool])
		assert.deepEqual(request.messages[1].content, [{ type: "image_url", image_url: { url: "data:image/png;base64,abc" } }])
		assert.equal(request.messages[2].reasoning_content, "inspect the image\nthen look it up")
		assert.equal(request.messages[2].tool_calls[0].id, "lookup-1")
		assert.equal(request.messages[2].tool_calls[0].function.name, "lookup")
		assert.equal(request.messages[3].tool_call_id, "lookup-1")
		assert.equal(request.messages[3].content, "result")
		assert.equal(request.messages[4].reasoning_content, "verified result")
		assert.equal(request.tools[0].function.name, "lookup")
		assert.equal(request.tool_choice, "auto")
	})

	it("streams reasoning, native tools, and cached usage", async () => {
		const { chunks } = await captureRequest({}, undefined, [lookupTool], [
			{ choices: [{ delta: { reasoning_content: "reason" } }] },
			{ choices: [{ delta: {
				content: "checking",
				tool_calls: [{ index: 0, id: "lookup-1", type: "function", function: { name: "lookup", arguments: "{}" } }],
			} }] },
			{ choices: [], usage: { prompt_tokens: 100, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 64 }, completion_tokens_details: { reasoning_tokens: 8 } } },
		])
		assert.deepEqual(chunks.slice(0, 2), [
			{ type: "reasoning", reasoning: "reason" },
			{ type: "text", text: "checking" },
		])
		const toolChunk = chunks[2]
		assert.equal(toolChunk.type, "tool_calls")
		if (toolChunk.type === "tool_calls") {
			assert.equal(toolChunk.tool_call.call_id, "lookup-1")
			assert.equal(toolChunk.tool_call.function.name, "lookup")
			assert.equal(toolChunk.tool_call.function.arguments, "{}")
		}
		assert.deepEqual(chunks[3], { type: "usage", inputTokens: 36, outputTokens: 12, cacheReadTokens: 64, cacheWriteTokens: 0, reasoningTokens: 8 })
	})
})
