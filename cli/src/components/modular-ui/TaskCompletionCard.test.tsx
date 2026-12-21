import { CardStatus, type Card } from "@shared/ExtensionMessage"
import { render } from "ink-testing-library"
import React from "react"
import { describe, expect, it, vi } from "vitest"
import { TaskCompletionCard } from "./TaskCompletionCard"

vi.mock("../../hooks/useTerminalSize", () => ({ useTerminalSize: () => ({ columns: 80, rows: 30, resizeKey: 0 }) }))

const card: Card = {
	id: "completion",
	header: "Task Completed",
	status: CardStatus.SUCCESS,
	renderType: "markdown",
	body:
		"## Answer\n\n**Formatted** with `inline code`.\n\n- First item\n\n" +
		Array.from({ length: 80 }, (_, index) => `Line ${index + 1}`).join("\n"),
}

const plain = (frame: string | undefined) => (frame ?? "").replace(/\u001B\[[0-9;]*m/g, "")

describe("TaskCompletionCard", () => {
	it("renders the complete Markdown answer without a card border or gutter", () => {
		const view = render(React.createElement(TaskCompletionCard, { card }))
		const frame = plain(view.lastFrame())
		expect(frame).toContain("☑ Task Completed")
		expect(frame).toContain("Answer")
		expect(frame).toContain("Formatted with inline code.")
		expect(frame).toContain("• First item")
		expect(frame).not.toMatch(/##|\*\*|`|[│╭╮╰╯]|scroll/)
		for (let line = 1; line <= 80; line++) expect(frame.split("\n")).toContain(`Line ${line}`)
		view.unmount()
	})

	it("does not disclose a suppressed final body", () => {
		const view = render(React.createElement(TaskCompletionCard, { card, suppressBody: true }))
		expect(plain(view.lastFrame())).toBe("☑ Task Completed")
		view.unmount()
	})

	it("keeps in-progress completion cards bounded and scrollable", () => {
		const view = render(
			React.createElement(TaskCompletionCard, {
				card: { ...card, status: CardStatus.RUNNING },
				maxBodyLines: 2,
				scrollOffset: 0,
			}),
		)
		const frame = plain(view.lastFrame())
		expect(frame).toContain("Task Completed")
		expect(frame).toContain("Line 80")
		expect(frame).not.toContain("Line 1\n")
		expect(frame).toContain("↑ scroll")
		view.unmount()
	})
})
