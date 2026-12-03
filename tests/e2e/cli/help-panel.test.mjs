import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import test from 'node:test'
import { requestSession, startSession } from './client.mjs'

test('/help shows shortcuts and slash commands, then returns to the prompt on Escape', async () => {
	const { session } = await startSession({ cols: 80, rows: 24 })
	const request = (action) => requestSession(session, action)
	try {
		await request({ operation: 'wait', text: '@ files' })
		await request({ operation: 'write', text: '/help' })
		await request({ operation: 'key', key: 'Enter' })
		await request({ operation: 'wait', text: 'Slash Commands' })
		// On a short terminal the first rows of the help panel are in scrollback.
		const help = await request({ operation: 'screen', scrollback: true })
		assert.match(help.scrollback.join('\n'), /Enter +Submit prompt/)
		assert.match(help.screen, /\/history +Browse previous tasks/)
		await request({ operation: 'key', key: 'Escape' })
		await request({ operation: 'write', text: 'back at the prompt' })
		const prompt = await request({ operation: 'wait', text: 'back at the prompt' })
		assert.doesNotMatch(prompt.screen, /Slash Commands/)
	} finally {
		await request({ operation: 'stop' })
		await rm(session, { recursive: true })
	}
})
