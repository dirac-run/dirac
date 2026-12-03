import { expect } from "chai"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"
import { AnthropicHandler } from "../anthropic"
import { AwsBedrockHandler, type AwsBedrockHandlerOptions } from "../bedrock"

async function* emptyStream() { }

async function drain(stream: AsyncIterable<unknown>): Promise<void> {
	for await (const _chunk of stream) { /* Consume the request. */ }
}

const fableId = "anthropic.claude-fable-5-2"

describe("Claude Fable 5.2 Bedrock inference profiles", () => {
	const supported: { title: string; options: AwsBedrockHandlerOptions; expected: string }[] = [
		{ title: "US cross-region", options: { awsUseCrossRegionInference: true, awsRegion: "us-east-1" }, expected: `us.${fableId}` },
		{ title: "Canada cross-region", options: { awsUseCrossRegionInference: true, awsRegion: "ca-central-1" }, expected: `us.${fableId}` },
		{ title: "global from Europe", options: { awsUseCrossRegionInference: true, awsUseGlobalInference: true, awsRegion: "eu-west-1" }, expected: `global.${fableId}` },
		{ title: "explicit global without double-prefixing", options: { apiModelId: `global.${fableId}`, awsUseCrossRegionInference: true, awsUseGlobalInference: true }, expected: `global.${fableId}` },
		{ title: "explicit US without double-prefixing", options: { apiModelId: `us.${fableId}`, awsUseCrossRegionInference: true }, expected: `us.${fableId}` },
	]
	for (const scenario of supported) {
		it(`resolves ${scenario.title}`, async () => {
			const handler = new AwsBedrockHandler({ apiModelId: fableId, ...scenario.options })
			expect(await handler.getModelId()).to.equal(scenario.expected)
			expect(handler.getModel().info).to.include({ contextWindow: 1_000_000, maxTokens: 128_000, thinkingAlwaysOn: true })
		})
	}

	const unsupported: { title: string; options: AwsBedrockHandlerOptions; message: string }[] = [
		{ title: "unprefixed in-region", options: {}, message: "requires cross-region inference" },
		{ title: "Europe geographic inference", options: { awsUseCrossRegionInference: true, awsRegion: "eu-west-1" }, message: "requires global inference" },
		{ title: "Asia geographic inference", options: { awsUseCrossRegionInference: true, awsRegion: "ap-northeast-1" }, message: "requires global inference" },
		{ title: "explicit EU profile", options: { apiModelId: `eu.${fableId}` }, message: "supports only US or global" },
		{ title: "explicit APAC profile", options: { apiModelId: `apac.${fableId}` }, message: "supports only US or global" },
	]
	for (const scenario of unsupported) {
		it(`rejects ${scenario.title} instead of routing to another geography`, async () => {
			const handler = new AwsBedrockHandler({ apiModelId: fableId, ...scenario.options })
			let caught: unknown
			try { await handler.getModelId() } catch (error) { caught = error }
			expect(caught).to.be.instanceOf(Error)
			expect((caught as Error).message).to.include(scenario.message)
		})
	}

	it("preserves custom model IDs without applying profile validation", async () => {
		const handler = new AwsBedrockHandler({ apiModelId: fableId, awsBedrockCustomSelected: true })
		expect(await handler.getModelId()).to.equal(fableId)
	})
})

describe("Claude Fable 5.2 Anthropic Fast mode", () => {
	afterEach(() => sinon.restore())

	it("sends the supported Fast mode payload and reports 2x prices", async () => {
		const handler = new AnthropicHandler({ apiKey: "key", apiModelId: "claude-fable-5-2", inferenceSpeed: "fast", thinkingBudgetTokens: 0, reasoningEffort: "xhigh" })
		const create = sinon.stub().resolves(emptyStream())
		sinon.stub(handler as any, "ensureClient").returns({ beta: { messages: { create } } })

		await drain(handler.createMessage("system", [{ role: "user", content: "hello" }]))

		const request = create.firstCall.args[0]
		expect(request).to.include({ model: "claude-fable-5-2", speed: "fast", max_tokens: 128_000 })
		expect(request).not.to.have.property("betas")
		expect(request.thinking).to.deep.equal({ type: "adaptive", display: "summarized" })
		expect(request.output_config).to.deep.equal({ effort: "xhigh" })
		expect(request.temperature).to.equal(undefined)
		expect(handler.getModel().info).to.include({ inputPrice: 16, outputPrice: 80, cacheWritesPrice: 20, cacheReadsPrice: 0.4 })
	})
})
