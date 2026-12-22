import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_STATUS_LINE_PREFERENCES } from "./statusline"
import { loadStatusLinePreferences, saveStatusLinePreferences, statusLinePreferencesPath } from "./statusline-storage"

let directory: string
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "dirac-statusline-"))
})
afterEach(async () => {
	vi.unstubAllEnvs()
	await fs.rm(directory, { recursive: true, force: true })
})

describe("CLI status line storage", () => {
	it("reads defaults without creating a file or directory", async () => {
		const filePath = path.join(directory, "missing", "cli-statusline.json")
		expect(await loadStatusLinePreferences(filePath)).toEqual(DEFAULT_STATUS_LINE_PREFERENCES)
		expect(await fs.readdir(directory)).toEqual([])
	})

	it("round-trips selections in a CLI-specific file, leaving shared settings untouched", async () => {
		vi.stubEnv("DIRAC_DIR", directory)
		const sharedPath = path.join(directory, "data", "globalState.json")
		await fs.mkdir(path.dirname(sharedPath), { recursive: true })
		await fs.writeFile(sharedPath, '{"mode":"plan"}\n')
		const preferences = { ...DEFAULT_STATUS_LINE_PREFERENCES, cache: true, hints: false }
		await saveStatusLinePreferences(preferences)
		expect(await loadStatusLinePreferences()).toEqual(preferences)
		expect(statusLinePreferencesPath()).toBe(path.join(directory, "data", "cli-statusline.json"))
		expect(await fs.readFile(sharedPath, "utf8")).toBe('{"mode":"plan"}\n')
		expect((await fs.readdir(path.join(directory, "data"))).sort()).toEqual(["cli-statusline.json", "globalState.json"])
		if (process.platform !== "win32") expect((await fs.stat(statusLinePreferencesPath())).mode & 0o777).toBe(0o600)
	})

	it("keeps --config profiles isolated via the existing DIRAC_DIR convention", async () => {
		vi.stubEnv("DIRAC_DIR", path.join(directory, "first"))
		await saveStatusLinePreferences({ ...DEFAULT_STATUS_LINE_PREFERENCES, cost: false })
		vi.stubEnv("DIRAC_DIR", path.join(directory, "second"))
		expect(await loadStatusLinePreferences()).toEqual(DEFAULT_STATUS_LINE_PREFERENCES)
		expect(await fs.readdir(directory)).toEqual(["first"])
	})

	it("fills missing known fields from defaults and ignores unknown fields", async () => {
		const filePath = path.join(directory, "preferences.json")
		await fs.writeFile(filePath, JSON.stringify({ version: 1, fields: { cost: false, futureField: true } }))
		expect(await loadStatusLinePreferences(filePath)).toEqual({ ...DEFAULT_STATUS_LINE_PREFERENCES, cost: false })
	})

	it.each([
		"not json",
		'{"version":2,"fields":{}}',
		'{"version":1,"fields":{"cost":"yes"}}',
	])("surfaces corrupt/unsupported preferences rather than silently overwriting them: %s", async (source) => {
		const filePath = path.join(directory, "preferences.json")
		await fs.writeFile(filePath, source)
		await expect(loadStatusLinePreferences(filePath)).rejects.toThrow()
		expect(await fs.readFile(filePath, "utf8")).toBe(source)
	})

	it("surfaces write failures", async () => {
		const blockedPath = path.join(directory, "not-a-directory")
		await fs.writeFile(blockedPath, "blocked")
		await expect(
			saveStatusLinePreferences(DEFAULT_STATUS_LINE_PREFERENCES, path.join(blockedPath, "preferences.json")),
		).rejects.toThrow()
	})
})
