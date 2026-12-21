import { execFileSync } from "node:child_process"
import { terminalLink } from "./terminal-link"

export { terminalLink }

/**
 * Copy text to the system clipboard using platform-native commands.
 * Returns true on success, false if no clipboard tool is available.
 */
export const copyToClipboardNative = (text: string): boolean => {
	const copy = (command: string, ...args: string[]): boolean => {
		try {
			execFileSync(command, args, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 2000 })
			return true
		} catch {
			return false
		}
	}
	if (process.platform === "darwin") return copy("pbcopy")
	if (process.platform === "win32") return copy("clip")
	if (process.platform !== "linux") return false
	if (process.env.WAYLAND_DISPLAY && copy("wl-copy")) return true
	return copy("xclip", "-selection", "clipboard") || copy("xsel", "--clipboard", "--input")
}
