import * as crypto from "node:crypto"
import * as fs from "fs/promises"
import * as path from "path"

export interface ToolPromotion {
	finalDir: string
	backupDir?: string
	containmentRoot?: string
}

function isWithinRoot(candidate: string, root: string): boolean {
	const relative = path.relative(root, candidate)
	return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

/**
 * Rejects any symlink segment along `targetPath` below `containmentRoot`, and verifies
 * that the deepest existing ancestor resolves inside the canonical `containmentRoot`.
 */
export async function assertSafeToolPath(targetPath: string, containmentRoot: string): Promise<void> {
	const resolvedRoot = path.resolve(containmentRoot)
	const resolvedTarget = path.resolve(targetPath)
	if (!isWithinRoot(resolvedTarget, resolvedRoot)) {
		throw new Error(`Tool path '${resolvedTarget}' escapes containment root '${resolvedRoot}'`)
	}

	let canonicalRoot: string | undefined
	try {
		canonicalRoot = await fs.realpath(resolvedRoot)
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
			throw error
		}
	}

	const relative = path.relative(resolvedRoot, resolvedTarget)
	const segments = relative ? relative.split(path.sep).filter(Boolean) : []
	let current = resolvedRoot
	let deepestExisting = canonicalRoot ? resolvedRoot : undefined

	for (const segment of segments) {
		current = path.join(current, segment)
		try {
			const stat = await fs.lstat(current)
			if (stat.isSymbolicLink()) {
				throw new Error(`Refusing to use symlink in tool path: '${current}'`)
			}
			deepestExisting = current
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				break
			}
			throw error
		}
	}

	if (canonicalRoot && deepestExisting) {
		const canonicalExisting = await fs.realpath(deepestExisting)
		if (!isWithinRoot(canonicalExisting, canonicalRoot)) {
			throw new Error(`Tool path '${resolvedTarget}' resolves outside containment root '${canonicalRoot}'`)
		}
	}
}

function defaultContainmentRoot(finalDir: string): string {
	return path.dirname(path.dirname(path.resolve(finalDir)))
}

export async function createToolStagingDirectory(finalDir: string, containmentRoot?: string): Promise<string> {
	const root = containmentRoot ?? defaultContainmentRoot(finalDir)
	const buildsDir = path.join(path.dirname(path.dirname(finalDir)), "tool-builds")
	await assertSafeToolPath(finalDir, root)
	await assertSafeToolPath(buildsDir, root)
	await fs.mkdir(buildsDir, { recursive: true })
	await assertSafeToolPath(buildsDir, root)
	return fs.mkdtemp(path.join(buildsDir, `${path.basename(finalDir)}-`))
}

export async function discardStagedTool(stagingDir: string, containmentRoot: string): Promise<void> {
	await assertSafeToolPath(stagingDir, containmentRoot)
	await fs.rm(stagingDir, { recursive: true, force: true })
}

export async function promoteStagedTool(stagingDir: string, finalDir: string, containmentRoot?: string): Promise<ToolPromotion> {
	const root = containmentRoot ?? defaultContainmentRoot(finalDir)
	const toolsDir = path.dirname(finalDir)
	const buildsDir = path.join(path.dirname(toolsDir), "tool-builds")

	await assertSafeToolPath(stagingDir, root)
	await assertSafeToolPath(toolsDir, root)
	await assertSafeToolPath(finalDir, root)
	await assertSafeToolPath(buildsDir, root)

	await fs.mkdir(toolsDir, { recursive: true })
	await fs.mkdir(buildsDir, { recursive: true })
	await assertSafeToolPath(finalDir, root)

	const backupDir = (await pathExists(finalDir))
		? path.join(buildsDir, `${path.basename(finalDir)}-backup-${crypto.randomUUID()}`)
		: undefined

	if (backupDir) {
		await fs.rename(finalDir, backupDir)
	}

	try {
		await fs.rename(stagingDir, finalDir)
		return { finalDir, backupDir, containmentRoot: root }
	} catch (error) {
		if (backupDir) {
			await fs.rename(backupDir, finalDir)
		}
		throw error
	}
}

export async function rollbackToolPromotion(promotion: ToolPromotion): Promise<void> {
	const root = promotion.containmentRoot ?? defaultContainmentRoot(promotion.finalDir)
	await assertSafeToolPath(promotion.finalDir, root)
	if (promotion.backupDir) {
		await assertSafeToolPath(promotion.backupDir, root)
	}
	await fs.rm(promotion.finalDir, { recursive: true, force: true })
	if (promotion.backupDir) {
		await fs.rename(promotion.backupDir, promotion.finalDir)
	}
}

export async function commitToolPromotion(promotion: ToolPromotion): Promise<void> {
	if (promotion.backupDir) {
		const root = promotion.containmentRoot ?? defaultContainmentRoot(promotion.finalDir)
		await assertSafeToolPath(promotion.backupDir, root)
		await fs.rm(promotion.backupDir, { recursive: true, force: true })
	}
}

async function pathExists(targetPath: string): Promise<boolean> {
	try {
		await fs.lstat(targetPath)
		return true
	} catch {
		return false
	}
}
