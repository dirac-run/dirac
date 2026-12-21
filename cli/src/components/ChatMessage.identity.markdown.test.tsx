import { DiracMessageType, type DiracMessage } from "@shared/ExtensionMessage"
import { render } from "ink-testing-library"
// biome-ignore lint/correctness/noUnusedImports: Classic JSX runtime requires React in scope.
import React from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ansiForeground, configureTerminalTheme, TerminalColorMode, theme } from "../constants/theme"
import { ChatMessage } from "./ChatMessage"

vi.mock("../hooks/useTerminalSize", () => ({
	useTerminalSize: () => ({ columns: 125, rows: 45, resizeKey: 0 }),
}))

afterEach(() => configureTerminalTheme(TerminalColorMode.DARK, {}))

describe("transcript identity markers", () => {
	it.each([TerminalColorMode.DARK, TerminalColorMode.LIGHT])("distinguishes user, assistant and reasoning in %s", (mode) => {
		configureTerminalTheme(mode, {})
		for (const [role, isReasoning, marker, color] of [
			["user", false, "❯", theme.userMessage],
			["assistant", false, "●", theme.assistantMessage],
			["assistant", true, "◇", theme.reasoningMessage],
		] as const) {
			const message: DiracMessage = {
				id: `${role}-${isReasoning}`,
				ts: 1,
				content: { type: DiracMessageType.MARKDOWN, role, isReasoning, content: "Check source carefully" },
			}
			const view = render(<ChatMessage message={message} reasoningDisplay="full" />)
			const frame = view.lastFrame() ?? ""
			expect(frame).toContain(`${ansiForeground(color)}${marker}`)
			expect(frame).not.toMatch(/[\uFE0E\uFE0F]/)
			if (isReasoning) {
				expect(frame).toContain("Thinking")
				expect(frame).toContain(`${ansiForeground(theme.muted)}Check source carefully`)
			}
			view.unmount()
		}
		expect(new Set([theme.userMessage, theme.assistantMessage, theme.agentMessage, theme.reasoningMessage]).size).toBe(4)
	})
})
