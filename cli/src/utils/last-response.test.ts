import { CardKind, CardStatus, type DiracMessage, DiracMessageType } from "@shared/ExtensionMessage"
import { ResponseOperation, responseCardInput } from "@shared/responseTool"
import { describe, expect, it } from "vitest"
import { lastResponseText } from "./last-response"

const completion = {
	id: "answer",
	ts: 1,
	content: {
		type: DiracMessageType.CARD,
		card: {
			id: "answer",
			kind: CardKind.TASK_COMPLETION,
			header: "Task Completed",
			status: CardStatus.SUCCESS,
			renderType: "markdown",
			body: "## Answer\n\n```ts\nconst greeting = '界'\n```",
		},
	},
} satisfies DiracMessage

describe("lastResponseText", () => {
	it("returns the whole answer, never a later prompt, reasoning, tool result or partial stream", () => {
		const later: DiracMessage[] = [
			{ id: "user", ts: 2, content: { type: DiracMessageType.MARKDOWN, role: "user", content: "one more thing" } },
			{ id: "thought", ts: 3, content: { type: DiracMessageType.MARKDOWN, isReasoning: true, content: "private" } },
			{
				id: "tool",
				ts: 4,
				content: {
					type: DiracMessageType.CARD,
					card: {
						id: "tool",
						header: "Output",
						status: CardStatus.SUCCESS,
						renderType: "text",
						body: "tool text",
					},
				},
			},
			{ id: "stream", ts: 5, content: { type: DiracMessageType.MARKDOWN, role: "assistant", content: "partial" } },
		]
		expect(lastResponseText(later, "stream")).toBeUndefined()
		expect(lastResponseText([completion, ...later], "stream")).toBe(completion.content.card.body)
		expect(lastResponseText([completion, ...later])).toBe("partial")
	})

	it("uses the latest plan's original Markdown rather than the previous completion", () => {
		const rawInput = responseCardInput(ResponseOperation.PLAN, "**New plan**")
		const card = { ...completion.content.card, kind: CardKind.GENERIC, header: "Proposed Plan", rawInput, body: "updated" }
		expect(lastResponseText([completion, { id: "plan", ts: 2, content: { type: DiracMessageType.CARD, card } }])).toBe(
			"**New plan**",
		)
	})
})
