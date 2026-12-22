import { Text } from "ink"
import { render } from "ink-testing-library"
// biome-ignore lint/correctness/noUnusedImports: Vitest transforms this test with the classic JSX runtime.
import React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_STATUS_LINE_PREFERENCES } from "../utils/statusline"
import { loadStatusLinePreferences, saveStatusLinePreferences } from "../utils/statusline-storage"
import { useStatusLinePreferences } from "./useStatusLinePreferences"

vi.mock("../utils/statusline-storage", () => ({
	statusLinePreferencesPath: () => "/isolated/data/cli-statusline.json",
	loadStatusLinePreferences: vi.fn(),
	saveStatusLinePreferences: vi.fn(),
}))

let latest: ReturnType<typeof useStatusLinePreferences>
function Harness() {
	latest = useStatusLinePreferences()
	return (
		<Text>
			{JSON.stringify(latest.preferences)} {latest.error}
		</Text>
	)
}
const delay = () => new Promise((resolve) => setTimeout(resolve, 20))

beforeEach(() => {
	vi.clearAllMocks()
	vi.mocked(loadStatusLinePreferences).mockResolvedValue({ ...DEFAULT_STATUS_LINE_PREFERENCES })
	vi.mocked(saveStatusLinePreferences).mockResolvedValue(undefined)
})

describe("useStatusLinePreferences", () => {
	it("loads persisted fields without writing on mount", async () => {
		vi.mocked(loadStatusLinePreferences).mockResolvedValue({ ...DEFAULT_STATUS_LINE_PREFERENCES, cost: false })
		const app = render(<Harness />)
		await delay()
		expect(latest.preferences.cost).toBe(false)
		expect(loadStatusLinePreferences).toHaveBeenCalledWith("/isolated/data/cli-statusline.json")
		expect(saveStatusLinePreferences).not.toHaveBeenCalled()
		app.unmount()
	})

	it("updates the footer only after successful persistence", async () => {
		let finish!: () => void
		vi.mocked(saveStatusLinePreferences).mockReturnValue(
			new Promise<void>((resolve) => {
				finish = resolve
			}),
		)
		const app = render(<Harness />)
		await delay()
		const next = { ...DEFAULT_STATUS_LINE_PREFERENCES, cost: false }
		const saving = latest.savePreferences(next)
		expect(latest.preferences.cost).toBe(true)
		finish()
		await saving
		await delay()
		expect(latest.preferences).toEqual(next)
		app.unmount()
	})

	it("does not overwrite a newly saved choice with a late initial read", async () => {
		let finishRead!: (preferences: typeof DEFAULT_STATUS_LINE_PREFERENCES) => void
		vi.mocked(loadStatusLinePreferences).mockReturnValue(
			new Promise((resolve) => {
				finishRead = resolve
			}),
		)
		const app = render(<Harness />)
		await delay()
		const next = { ...DEFAULT_STATUS_LINE_PREFERENCES, cost: false }
		await latest.savePreferences(next)
		finishRead({ ...DEFAULT_STATUS_LINE_PREFERENCES })
		await delay()
		expect(latest.preferences).toEqual(next)
		app.unmount()
	})

	it("surfaces corrupt reads without writing and clears the error on an explicit successful save", async () => {
		vi.mocked(loadStatusLinePreferences).mockRejectedValue(new Error("invalid saved fields"))
		const app = render(<Harness />)
		await delay()
		expect(latest.error).toBe("invalid saved fields")
		expect(saveStatusLinePreferences).not.toHaveBeenCalled()
		await latest.savePreferences(DEFAULT_STATUS_LINE_PREFERENCES)
		await delay()
		expect(latest.error).toBeNull()
		app.unmount()
	})

	it("rejects a failed save without changing the displayed preferences", async () => {
		vi.mocked(saveStatusLinePreferences).mockRejectedValue(new Error("disk full"))
		const app = render(<Harness />)
		await delay()
		await expect(latest.savePreferences({ ...DEFAULT_STATUS_LINE_PREFERENCES, cost: false })).rejects.toThrow("disk full")
		expect(latest.preferences).toEqual(DEFAULT_STATUS_LINE_PREFERENCES)
		app.unmount()
	})
})
