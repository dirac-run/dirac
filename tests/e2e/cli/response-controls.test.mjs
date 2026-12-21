import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { requestSession, startSession } from "./client.mjs"
import { MARKDOWN_RESPONSE } from "./fixture-provider.mjs"

async function start(context, options = {}) {
	const { session } = await startSession({ cols: 110, rows: 30, ...options })
	context.after(async () => {
		await requestSession(session, { operation: "stop" })
		await rm(session, { recursive: true })
	})
	const request = (operation, fields) => requestSession(session, { operation, ...fields })
	const wait = (text) => request("wait", { text, timeoutMs: 10000 })
	const key = (key) => request("key", { key })
	const submit = async (text) => {
		const draft = await request("write", { text })
		assert.doesNotMatch(draft.screen, /No commands matching/)
		return key("Enter")
	}
	await wait("@ files")
	return { session, submit, wait, key, request }
}

test("/copy copies the original answer without sending a turn or touching the real clipboard", async (context) => {
	if (process.platform === "win32") return context.skip("The isolated clipboard shim needs POSIX executables")
	// Only the detached harness inherits this path. Its HOME is the private fixture home.
	const bin = await mkdtemp(path.join(tmpdir(), "dirac-copy-"))
	context.after(() => rm(bin, { recursive: true }))
	for (const command of ["xclip", "xsel", "wl-copy", "pbcopy"]) {
		await writeFile(path.join(bin, command), '#!/bin/sh\ncat > "$HOME/copied.md"\n', { mode: 0o700 })
	}
	const previousPath = process.env.PATH
	process.env.PATH = `${bin}${path.delimiter}${previousPath}`
	let cli
	try {
		cli = await start(context, { fixture: "markdown-response" })
	} finally {
		process.env.PATH = previousPath
	}
	await cli.submit("/copy")
	assert.equal((await cli.wait("No response to copy")).fixtureRequests, 0)
	await cli.submit("/askDirac what are the auto-approved commands?")
	await cli.wait("Approval summary:")
	await cli.submit("/copy")
	assert.equal((await cli.wait("Copied last response")).fixtureRequests, 1)
	assert.equal(await readFile(path.join(cli.session, "home", "copied.md"), "utf8"), MARKDOWN_RESPONSE)
})

test("/statusline opens locally, cancels without changes, and saves the selection", async (context) => {
	const cli = await start(context)
	await cli.submit("/statusline")
	assert.equal((await cli.wait("Status line")).fixtureRequests, 0)
	await cli.request("write", { text: " " })
	await cli.key("Escape")
	assert.match((await cli.wait("@ files")).screen, /tui-fixture/)
	await cli.submit("/statusline")
	await cli.wait("Status line")
	await cli.request("write", { text: " " })
	await cli.key("Enter")
	const saved = await cli.wait("@ files")
	assert.doesNotMatch(saved.screen, /tui-fixture/)
	assert.equal(saved.fixtureRequests, 0)
	assert.doesNotMatch(saved.screen, /Status line/)
	const config = JSON.parse(await readFile(path.join(cli.session, "home", "data", "cli-statusline.json"), "utf8"))
	assert.equal(config.fields.model, false)
	await cli.submit("/statusline")
	await cli.wait("[ ] Model")
})
