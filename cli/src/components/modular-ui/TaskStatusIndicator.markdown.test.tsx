import { TaskStatus } from "@shared/ExtensionMessage"
import { render } from "ink-testing-library"
// biome-ignore lint/correctness/noUnusedImports: Classic JSX runtime requires React in scope.
import React from "react"
import { describe, expect, it } from "vitest"
import { ansiForeground, theme } from "../../constants/theme"
import { TaskStatusIndicator } from "./TaskStatusIndicator"
import { TaskletReceiptBody } from "./TaskletReceiptBody"

const plain = (frame: string) => frame.replace(/\u001B\[[0-9;]*m/g, "")

describe("localized terminal status feedback", () => {
	it("replaces generic completion wording with one un-dimmed blue checkbox", () => {
		const view = render(<TaskStatusIndicator status={TaskStatus.COMPLETED} />)
		const frame = view.lastFrame() ?? ""
		expect(plain(frame)).toBe("☑")
		expect(frame).toContain(`${ansiForeground(theme.success)}☑`)
		expect(frame).not.toContain("\u001B[2m")
		view.unmount()
	})

	it.each([
		[TaskStatus.AWAITING_USER_INPUT, "Needs input"],
		[TaskStatus.CANCELLED, "Cancelled"],
		[TaskStatus.IDLE, "Ready"],
	] as const)("retains the meaningful %s status", (status, label) => {
		const view = render(<TaskStatusIndicator status={status} />)
		expect(plain(view.lastFrame() ?? "")).toBe(label)
		view.unmount()
	})

	it("shows receipt failure once without coloring error details or the entire row red", () => {
		const view = render(
			<TaskletReceiptBody
				receipt={{
					operation: "message",
					outcome: "failed",
					rows: [{ operation: "message", title: "Check source", outcome: "failed", error: "Authority changed" }],
				}}
			/>,
		)
		const frame = view.lastFrame() ?? ""
		expect(plain(frame)).toContain("Check source — ×")
		expect(plain(frame)).toContain("Authority changed")
		expect(plain(frame)).not.toMatch(/Failed|Error:/)
		expect(frame).toContain(`${ansiForeground(theme.error)}×`)
		expect(frame).not.toContain(`${ansiForeground(theme.error)}Authority changed`)
		view.unmount()
	})
})
