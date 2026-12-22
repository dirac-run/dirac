import assert from "node:assert/strict"
import { once } from "node:events"
import { readFile, rm, writeFile, mkdtemp } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { REPO_ROOT, requestSession, startSession } from "./client.mjs"
import { startFixtureProvider } from "./fixture-provider.mjs"

const FABLE = "claude-fable-5-2"
const SONNET = "claude-sonnet-5-5"
const DONE = "Model switch fixture completed."
const TIMEOUT = 45_000

async function setup(t, { speed = "default", flags = [], separateModels = false } = {}) {
	const home = await mkdtemp(path.join(tmpdir(), "dirac-model-switch-"))
	let compatible
	let session
	let closeAnthropic
	t.after(async () => {
		try {
			if (session) {
				await requestSession(session, { operation: "stop" })
				await rm(session, { recursive: true, force: true })
			}
		} finally {
			await Promise.all([compatible?.stop(), closeAnthropic?.(), rm(home, { recursive: true, force: true })])
		}
	})
	compatible = await startFixtureProvider(home)
	const requests = []
	const anthropic = createServer(async (request, response) => {
		if (request.method !== "POST" || new URL(request.url, "http://localhost").pathname !== "/v1/messages") {
			response.writeHead(404).end()
			return
		}
		let body = ""
		for await (const chunk of request) body += chunk
		const { model, output_config, speed } = JSON.parse(body)
		requests.push({ model, effort: output_config?.effort, speed })
		const events = [
			{ type: "message_start", message: { usage: { input_tokens: 1 } } },
			{ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "fixture-respond", name: "respond", input: {} } },
			{ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ operation: "complete", text: DONE }) } },
			{ type: "content_block_stop", index: 0 },
			{ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } },
			{ type: "message_stop" },
		]
		response.writeHead(200, { "content-type": "text/event-stream" })
		response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""))
	})
	anthropic.listen(0, "127.0.0.1")
	await once(anthropic, "listening")
	closeAnthropic = () => {
		anthropic.closeAllConnections()
		return new Promise((resolve, reject) => anthropic.close(error => error ? reject(error) : resolve()))
	}
	const settingsFile = path.join(home, "data", "globalState.json")
	const secretsFile = path.join(home, "data", "secrets.json")
	const readJson = async file => JSON.parse(await readFile(file, "utf8"))
	await writeFile(settingsFile, JSON.stringify({
		...await readJson(settingsFile),
		actModeApiProvider: "anthropic",
		planModeApiProvider: "anthropic",
		actModeApiModelId: FABLE,
		planModeApiModelId: FABLE,
		actModeReasoningEffort: "medium",
		planActSeparateModelsSetting: separateModels,
		planModeReasoningEffort: separateModels ? "high" : "medium",
		actModeInferenceSpeed: speed,
		planModeInferenceSpeed: speed,
		anthropicBaseUrl: `http://127.0.0.1:${anthropic.address().port}`,
	}))
	await writeFile(secretsFile, JSON.stringify({ ...await readJson(secretsFile), apiKey: "local-tui-fixture" }), { mode: 0o600 })
	const started = await startSession({
		args: [path.join(REPO_ROOT, "cli/dist/cli.mjs"), "--config", home, "--no-index", ...flags],
		cols: 110,
		rows: 35,
	})
	session = started.session
	const request = command => requestSession(session, command)
	const wait = async text => (await request({ operation: "wait", text, timeoutMs: 10_000 })).screen
	const key = async (key, count) => (await request({ operation: "key", key, count })).screen
	const write = text => request({ operation: "write", text })
	const submit = async text => { await write(text); return key("Enter") }
	await wait("@ files")
	return { key, wait, write, submit, requests, compatible, readSettings: () => readJson(settingsFile) }
}

test("/models replaces the startup selection in the footer and next request", { timeout: TIMEOUT }, async t => {
	const cli = await setup(t, { flags: ["--provider", "anthropic", "--model", FABLE, "--reasoning-effort", "medium"] })
	const startup = await cli.wait(FABLE)
	assert.match(startup, /anthropic: claude-fable-5-2 \(medium\) ·/)
	assert.match(startup, /Shift\+Tab auto-approve/)
	await cli.submit("/models")
	await cli.key("Down")
	assert.match(await cli.key("Enter"), /❯ claude-fable-5-2/)
	assert.match(await cli.key("Down"), /❯ claude-sonnet-5-5/)
	await cli.key("Enter")
	await cli.wait("Reasoning: high")
	assert.equal((await cli.readSettings()).actModeApiModelId, FABLE, "choosing a model with effort options should wait for an effort")
	await cli.write("Reasoning: high")
	assert.match(await cli.wait("❯ Reasoning: high"), /Reasoning: high/)
	const screen = await cli.key("Enter")
	assert.doesNotMatch(screen, /Save selection/, "choosing an effort should apply the model without another confirmation")
	assert.match(await cli.wait(`anthropic: ${SONNET} (high) ·`), /@ files/, "the selection should close the picker and replace the startup override")
	const saved = await cli.readSettings()
	assert.equal(saved.actModeApiModelId, SONNET)
	assert.equal(saved.actModeReasoningEffort, "high")
	await cli.submit("/askDirac Verify the selected model.")
	await cli.wait(DONE)
	assert.match(await cli.wait("Context <1%"), /<\$0\.001/)
	assert.deepEqual(cli.requests, [{ model: SONNET, effort: "high", speed: undefined }])
})

test("the footer follows separate Plan and Act effort settings", { timeout: TIMEOUT }, async t => {
	const cli = await setup(t, { separateModels: true })
	await cli.wait(`${FABLE} (medium) · ● Act`)
	await cli.key("Tab")
	await cli.wait(`${FABLE} (high) · ● Plan`)
	await cli.key("Tab")
	await cli.wait(`${FABLE} (medium) · ● Act`)
	assert.deepEqual(cli.requests, [])
})

test("choosing a provider and a model without effort options applies the selection on Enter", { timeout: TIMEOUT }, async t => {
	const cli = await setup(t)
	await cli.submit("/models")
	assert.match(await cli.wait("❯ Provider / endpoint"), /Provider \/ endpoint/)
	await cli.key("Enter")
	await cli.write("OpenAI Compatible")
	await cli.wait("❯ OpenAI Compatible")
	await cli.key("Enter")
	await cli.wait("❯ tui-fixture")
	const screen = await cli.key("Enter")
	assert.doesNotMatch(screen, /Save selection/, "a model without effort options should apply immediately")
	await cli.wait("openai: tui-fixture ·")
	assert.equal((await cli.readSettings()).actModeApiProvider, "openai")
	await cli.submit("/askDirac Verify the selected provider and model.")
	await cli.wait("Response line 80")
	assert.equal(cli.compatible.requests, 1)
	assert.deepEqual(cli.requests, [])
})

test("Escape from effort selection leaves the provider, model and effort unchanged", { timeout: TIMEOUT }, async t => {
	const cli = await setup(t)
	await cli.submit("/model")
	await cli.key("Down")
	await cli.key("Enter")
	await cli.wait(`❯ ${FABLE}`)
	await cli.key("Down")
	await cli.key("Enter")
	await cli.wait("Select reasoning effort")
	await cli.key("Escape")
	await cli.wait(`anthropic: ${FABLE} (medium) ·`)
	const saved = await cli.readSettings()
	assert.equal(saved.actModeApiModelId, FABLE)
	assert.equal(saved.actModeReasoningEffort, "medium")
})

test("/fast turns Fast mode off and back on", { timeout: TIMEOUT }, async t => {
	const cli = await setup(t, { speed: "fast" })
	await cli.wait(`${FABLE} (medium) fast`)
	await cli.submit("/fast")
	await cli.wait(`anthropic: ${FABLE} (medium) ·`)
	assert.equal((await cli.readSettings()).actModeInferenceSpeed, "fast", "/fast is session-only")
	await cli.submit("/askDirac Verify standard inference.")
	await cli.wait(DONE)
	assert.deepEqual(cli.requests, [{ model: FABLE, effort: "medium", speed: undefined }])
	await cli.submit("/fast")
	await cli.wait(`${FABLE} (medium) fast`)
})

test("/providers switches from Fast mode to a provider without inference speed controls", { timeout: TIMEOUT }, async t => {
	const cli = await setup(t, { speed: "fast", flags: ["--speed", "fast"] })
	await cli.wait(`${FABLE} (medium) fast`)
	await cli.submit("/providers")
	await cli.write("OpenAI Compatible")
	assert.match(await cli.wait("❯ OpenAI Compatible (Configured)"), /Select Provider/)
	const screen = await cli.key("Enter")
	assert.doesNotMatch(screen, /does not support Fast mode/)
	assert.match(await cli.wait("openai: tui-fixture ·"), /openai: tui-fixture ·/)
	const saved = await cli.readSettings()
	assert.equal(saved.actModeInferenceSpeed, "default")
	assert.equal(saved.planModeInferenceSpeed, "default")
	await cli.submit("/askDirac Verify the new provider.")
	await cli.wait("Response line 80")
	assert.equal(cli.compatible.requests, 1)
	assert.deepEqual(cli.requests, [])
})
