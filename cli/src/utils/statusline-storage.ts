import { diracHomeDir } from "@shared/config/environment"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { DEFAULT_STATUS_LINE_PREFERENCES, STATUS_LINE_FIELDS, type StatusLinePreferences } from "./statusline"

export function statusLinePreferencesPath(): string {
	return path.join(diracHomeDir(), "data", "cli-statusline.json")
}

export async function loadStatusLinePreferences(filePath = statusLinePreferencesPath()): Promise<StatusLinePreferences> {
	let source: string
	try {
		source = await fs.readFile(filePath, "utf8")
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_STATUS_LINE_PREFERENCES }
		throw error
	}
	const stored: unknown = JSON.parse(source)
	if (
		!stored ||
		typeof stored !== "object" ||
		!("version" in stored) ||
		stored.version !== 1 ||
		!("fields" in stored) ||
		!stored.fields ||
		typeof stored.fields !== "object"
	) {
		throw new Error("Invalid CLI status line preferences")
	}
	const preferences = { ...DEFAULT_STATUS_LINE_PREFERENCES }
	for (const { key } of STATUS_LINE_FIELDS) {
		const value = (stored.fields as Record<string, unknown>)[key]
		if (value === undefined) continue
		if (typeof value !== "boolean") throw new Error(`Invalid CLI status line preference: ${key}`)
		preferences[key] = value
	}
	return preferences
}

export async function saveStatusLinePreferences(
	preferences: StatusLinePreferences,
	filePath = statusLinePreferencesPath(),
): Promise<void> {
	await fs.mkdir(path.dirname(filePath), { recursive: true })
	const temporaryPath = `${filePath}.${randomUUID()}.tmp`
	try {
		await fs.writeFile(temporaryPath, `${JSON.stringify({ version: 1, fields: preferences }, null, 2)}\n`, { mode: 0o600 })
		await fs.rename(temporaryPath, filePath)
	} finally {
		await fs.rm(temporaryPath, { force: true })
	}
}
