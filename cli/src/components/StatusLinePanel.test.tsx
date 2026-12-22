import type { Key } from "ink"
import { render } from "ink-testing-library"
// biome-ignore lint/correctness/noUnusedImports: Vitest transforms this test with the classic JSX runtime.
import React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_STATUS_LINE_PREFERENCES, STATUS_LINE_FIELDS } from "../utils/statusline"
import { StatusLinePanel } from "./StatusLinePanel"

const captured = vi.hoisted(() => ({ handler: null as ((input: string, key: Key) => void) | null, isActive: false }))
const terminal = vi.hoisted(() => ({ columns: 120, rows: 40, resizeKey: 0 }))
vi.mock("../hooks/useTerminalSize", () => ({ useTerminalSize: () => terminal }))
vi.mock("ink", async (importOriginal) => {
	const actual = await importOriginal<typeof import("ink")>()
	return {
		...actual,
		useInput: (handler: typeof captured.handler, options: { isActive?: boolean }) => {
			captured.handler = handler
			captured.isActive = options.isActive ?? true
		},
	}
})

const delay = () => new Promise((resolve) => setTimeout(resolve, 20))
async function press(input: string, key: Partial<Key> = {}) {
	if (!captured.handler) throw new Error("Missing input handler")
	captured.handler(input, key as Key)
	await delay()
}

beforeEach(() => {
	terminal.rows = 40
	terminal.columns = 120
	captured.handler = null
})

describe("StatusLinePanel", () => {
	it("shows current selections and keyboard instructions", () => {
		const app = render(<StatusLinePanel preferences={DEFAULT_STATUS_LINE_PREFERENCES} onSave={vi.fn()} onClose={vi.fn()} />)
		expect(app.lastFrame()).toContain("[x] Model")
		expect(app.lastFrame()).toContain("[x] Cost")
		expect(app.lastFrame()).toContain("[x] Reasoning effort")
		expect(app.lastFrame()).toContain("Reset to defaults")
		expect(app.lastFrame()).toContain("Space toggle/reset · Enter save · Esc cancel")
		app.unmount()
	})

	it("edits a local draft with Space and arrows, saving only on Enter", async () => {
		const onSave = vi.fn().mockResolvedValue(undefined)
		const onClose = vi.fn()
		const app = render(<StatusLinePanel preferences={DEFAULT_STATUS_LINE_PREFERENCES} onSave={onSave} onClose={onClose} />)
		await press(" ")
		await press("", { downArrow: true })
		await press(" ")
		expect(app.lastFrame()).toContain("[ ] Model")
		expect(app.lastFrame()).toContain("[ ] Reasoning effort")
		expect(onSave).not.toHaveBeenCalled()
		await press("", { return: true })
		expect(onSave).toHaveBeenCalledWith({ ...DEFAULT_STATUS_LINE_PREFERENCES, model: false, reasoningEffort: false })
		expect(onClose).toHaveBeenCalledOnce()
		expect(DEFAULT_STATUS_LINE_PREFERENCES.model).toBe(true)
		app.unmount()
	})

	it("discards changes on Esc without saving", async () => {
		const onSave = vi.fn()
		const onClose = vi.fn()
		const app = render(<StatusLinePanel preferences={DEFAULT_STATUS_LINE_PREFERENCES} onSave={onSave} onClose={onClose} />)
		await press(" ")
		await press("", { escape: true })
		expect(onClose).toHaveBeenCalledOnce()
		expect(onSave).not.toHaveBeenCalled()
		app.unmount()
	})

	it("resets the draft to defaults and waits for Enter to persist", async () => {
		const onSave = vi.fn()
		const app = render(
			<StatusLinePanel
				preferences={{ ...DEFAULT_STATUS_LINE_PREFERENCES, cost: false }}
				onSave={onSave}
				onClose={vi.fn()}
			/>,
		)
		for (let index = 0; index < STATUS_LINE_FIELDS.length; index++) await press("", { downArrow: true })
		await press(" ")
		expect(app.lastFrame()).toContain("[x] Cost")
		expect(onSave).not.toHaveBeenCalled()
		await press("", { return: true })
		expect(onSave).toHaveBeenCalledWith(DEFAULT_STATUS_LINE_PREFERENCES)
		app.unmount()
	})

	it("keeps errors visible and does not close on failed saves", async () => {
		const onClose = vi.fn()
		const app = render(
			<StatusLinePanel
				preferences={DEFAULT_STATUS_LINE_PREFERENCES}
				onSave={vi.fn().mockRejectedValue(new Error("disk full"))}
				onClose={onClose}
			/>,
		)
		await press("", { return: true })
		expect(app.lastFrame()).toContain("Could not save: disk full")
		expect(onClose).not.toHaveBeenCalled()
		app.unmount()
	})

	it("scrolls the chooser within a short terminal and clamps selection", async () => {
		terminal.rows = 15
		const app = render(<StatusLinePanel preferences={DEFAULT_STATUS_LINE_PREFERENCES} onSave={vi.fn()} onClose={vi.fn()} />)
		for (let index = 0; index < STATUS_LINE_FIELDS.length + 3; index++) await press("", { downArrow: true })
		expect(app.lastFrame()).toContain("› Reset to defaults")
		const count = STATUS_LINE_FIELDS.length + 1
		expect(app.lastFrame()).toContain(`${count}/${count}`)
		expect(app.lastFrame()!.split("\n").length).toBeLessThanOrEqual(8)
		app.unmount()
	})

	it("ignores terminal response sequences", async () => {
		const onSave = vi.fn()
		const app = render(<StatusLinePanel preferences={DEFAULT_STATUS_LINE_PREFERENCES} onSave={onSave} onClose={vi.fn()} />)
		await press("\x1b[4;991;1710t")
		await press("", { return: true })
		expect(onSave).toHaveBeenCalledWith(DEFAULT_STATUS_LINE_PREFERENCES)
		app.unmount()
	})
})
