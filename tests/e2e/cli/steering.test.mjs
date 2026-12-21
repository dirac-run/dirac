import assert from "node:assert/strict"
import { readFile, rm } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { requestSession, startSession } from "./client.mjs"
import { MODE_DONE, MODE_REQUESTS, MODE_STREAM } from "./fixture-provider.mjs"

async function checkSteering(prompt, rows) {
	const { session } = await startSession({ fixture: "mode-stream", cols: 100, rows })
	const guidance = "Include the details about lemons 721."
	const wait = (text) => requestSession(session, { operation: "wait", text, timeoutMs: 15000 })
	const submit = async (text) => {
		await requestSession(session, { operation: "write", text })
		await requestSession(session, { operation: "key", key: "Enter" })
	}
	try {
		const welcome = await wait("@ files")
		assert.doesNotMatch(welcome.screen, /\(Goal\)|Ctrl\+G details/)
		await submit(prompt)
		const streaming = await wait(MODE_STREAM)
		if (prompt.startsWith("/goal ")) {
			assert.match(streaming.screen, /Act \(Goal\)/)
			assert.match(streaming.screen, /\(steer Goal\)/)
		} else {
			assert.doesNotMatch(streaming.screen, /\(Goal\)|Ctrl\+G details/)
			assert.match(streaming.screen, /\(steer\)/)
		}
		await submit(guidance)
		const queued = await wait(`❯ ${guidance}`)
		assert.equal(queued.fixtureRequests, 1, "Steering must not restart the active stream")
		assert.match(queued.screen, /Queued for next turn/)

		const config = JSON.parse(await readFile(path.join(session, "home", "data", "globalState.json"), "utf8"))
		const release = await fetch(new URL("/fixture/release-stream", config.openAiBaseUrl), { method: "POST" })
		assert.equal(release.status, 204)
		await wait(MODE_DONE)
		const completed = await requestSession(session, { operation: "screen", scrollback: true })
		const transcript = completed.scrollback.join("\n")
		assert.equal(transcript.split(guidance).length - 1, 1, "The same transcript entry must update in place")
		assert.match(transcript, /Sent with next turn/)
		assert.doesNotMatch(transcript, /Queued for next turn/)

		const requests = (await readFile(path.join(session, "home", MODE_REQUESTS), "utf8")).trim().split("\n").map(JSON.parse)
		assert.equal(requests.length, 2)
		const userMessages = requests[1].messages.filter((message) => message.role === "user")
		assert.equal(JSON.stringify(userMessages).split(guidance).length - 1, 1, "Deliver steering exactly once")
	} finally {
		await requestSession(session, { operation: "stop" })
		await rm(session, { recursive: true })
	}
}

test("steering during streaming echoes once and changes from queued to sent", { timeout: 60000 }, () =>
	checkSteering("/askDirac Tell me about fruit.", 30))

test("Goal steering keeps its status when the completion leaves only one row for guidance", { timeout: 60000 }, () =>
	checkSteering("/goal Tell me about fruit.", 36))
