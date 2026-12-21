import {
	CardKind,
	CardStatus,
	type DiracMessage,
	DiracMessageType,
	SteeringTranscriptStatus,
	TaskStatus,
} from "@shared/ExtensionMessage"
import { render } from "ink-testing-library"
import React from "react"
import { describe, expect, it } from "vitest"
import { type ChatTimelineResult, useChatTimeline } from "./useChatTimeline"

const body = Array.from({ length: 80 }, (_, index) => `Response line ${index + 1}`).join("\n")
const user: DiracMessage = {
	id: "user",
	ts: 1,
	content: { type: DiracMessageType.MARKDOWN, role: "user", content: "Respond" },
}
const response = (status = CardStatus.SUCCESS, header = "Task Completed"): DiracMessage => ({
	id: "response",
	ts: 2,
	content: { type: DiracMessageType.CARD, card: { id: "completion", header, status, renderType: "markdown", body } },
})

function timelineHarness(initial: DiracMessage[], taskStatus = TaskStatus.COMPLETED, suppressBody = false) {
	let result: ChatTimelineResult
	function Harness({ messages, status }: { messages: DiracMessage[]; status: TaskStatus }) {
		result = useChatTimeline({
			messages,
			taskStatus: status,
			showHeader: false,
			layoutRows: { liveViewportRows: 10, activeContentRows: 8, compactHistoryRows: 0 },
			terminalColumns: 60,
			shouldSuppressCardBody: () => suppressBody,
		})
		return null
	}
	const view = render(React.createElement(Harness, { messages: initial, status: taskStatus }))
	return {
		get result() {
			return result!
		},
		rerender(messages: DiracMessage[], status = taskStatus) {
			view.rerender(React.createElement(Harness, { messages, status }))
		},
		unmount: view.unmount,
	}
}

const staticMessages = (timeline: ChatTimelineResult) =>
	timeline.staticItems.flatMap((item) => (item.type === "message" ? [item.message] : []))

describe("completed response transcript", () => {
	it("archives the full successful response immediately, without requiring a task-status match", () => {
		const view = timelineHarness([user, response(CardStatus.RUNNING)], TaskStatus.EXECUTING_TOOL)
		expect(view.result.dynamicScrollMaxOffset).toBeGreaterThan(0)
		expect(staticMessages(view.result)).toEqual([user])
		const completed = response()
		view.rerender([user, completed], TaskStatus.EXECUTING_TOOL)
		expect(staticMessages(view.result)).toEqual([user, completed])
		expect(view.result.dynamicItems).toEqual([])
		expect(view.result.dynamicScrollMaxOffset).toBe(0)
		view.unmount()
	})

	it("never appends the same stable card again on status changes, replayed IDs, or follow-up", () => {
		const completed = response()
		const view = timelineHarness([user, completed])
		view.rerender([user, { ...response(), id: "new-transport-id" }], TaskStatus.AWAITING_USER_INPUT)
		expect(staticMessages(view.result)).toEqual([user, completed])
		const followup: DiracMessage = { ...user, id: "followup", ts: 3 }
		view.rerender([user, completed, followup], TaskStatus.THINKING)
		expect(staticMessages(view.result)).toEqual([user, completed])
		expect(view.result.dynamicItems.some((item) => item.type === "message" && item.message.id === "response")).toBe(false)
		view.unmount()
	})

	it.each(["Proposed Plan", "Feedback", "Other output"])("keeps %s scrollable even when task status is completed", (header) => {
		const view = timelineHarness([user, response(CardStatus.SUCCESS, header)])
		expect(view.result.dynamicScrollMaxOffset).toBeGreaterThan(0)
		expect(staticMessages(view.result)).toEqual([user])
		view.unmount()
	})

	it("uses explicit completion kind and still archives QUIET completions without allocating body rows", () => {
		const completed = response()
		if (completed.content.type !== DiracMessageType.CARD) throw new Error("Expected card")
		completed.content.card.kind = CardKind.TASK_COMPLETION
		completed.content.card.header = "Custom heading"
		const view = timelineHarness([user, completed], TaskStatus.COMPLETED, true)
		expect(staticMessages(view.result)).toEqual([user, completed])
		expect(view.result.dynamicItems).toEqual([])
		view.unmount()
	})

	it("does not archive queued steering ahead of a completion until its delivery status settles", () => {
		const guidance = {
			id: "guidance",
			ts: 2,
			content: {
				type: DiracMessageType.MARKDOWN,
				role: "user",
				content: "Check this",
				steering: { status: SteeringTranscriptStatus.QUEUED },
			},
		} satisfies DiracMessage
		const completed = response()
		const view = timelineHarness([user, guidance, completed])
		expect(staticMessages(view.result)).toEqual([user])
		const sent: DiracMessage = {
			...guidance,
			content: { ...guidance.content, steering: { status: SteeringTranscriptStatus.SENT } },
		}
		view.rerender([user, sent, completed])
		expect(staticMessages(view.result)).toEqual([user, sent, completed])
		expect(view.result.dynamicItems).toEqual([])
		view.unmount()
	})
})
