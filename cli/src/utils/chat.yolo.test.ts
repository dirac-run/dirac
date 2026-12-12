import { CardStatus, DiracMessageType, type DiracMessage } from "@shared/ExtensionMessage"
import { describe, expect, it } from "vitest"
import { isYoloSuppressed } from "./chat"

describe("YOLO approval prompts", () => {
	it("shows actions when an API authentication request fails", () => {
		const message: DiracMessage = {
			id: "auth-failure",
			ts: 1,
			content: {
				type: DiracMessageType.CARD,
				card: {
					id: "auth-failure",
					header: "API Request Failed",
					renderType: "text",
					status: CardStatus.WAITING_FOR_INPUT,
					requireApproval: true,
					actions: [{ label: "Retry", value: "approve" }, { label: "Cancel", value: "reject" }],
				},
			},
		}
		expect(isYoloSuppressed(true, message)).toBe(false)
	})
})
