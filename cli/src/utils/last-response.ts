import { isSuccessfulTaskCompletionCard } from "@shared/cardIdentity"
import { type DiracMessage, DiracMessageType } from "@shared/ExtensionMessage"
import { isPlanResponseCard, isQuestionResponseCard } from "@shared/responseTool"
import { cardBodyForDisplay } from "./card-body"

/** Read the root conversation, not the clipped, styled terminal projection. */
export function lastResponseText(messages: readonly DiracMessage[], activeVoiceStreamId?: string): string | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const { id, content } = messages[index]
		if (id === activeVoiceStreamId) continue
		if (content.type === DiracMessageType.MARKDOWN) {
			if (content.role === "user" || content.isReasoning || content.steering || content.agentId !== undefined) continue
			if (content.content.trim()) return content.content
		}
		if (content.type !== DiracMessageType.CARD) continue
		const { card } = content
		if (card.communication || card.taskletReceipt) continue
		if (isSuccessfulTaskCompletionCard(card) && card.body?.trim()) return cardBodyForDisplay(card.body, card.renderType)
		if (isPlanResponseCard(card) || isQuestionResponseCard(card)) {
			// An answered question's display body may already contain the user's answer.
			const text = typeof card.rawInput?.text === "string" ? card.rawInput.text : card.body
			if (text?.trim()) return text
		}
	}
	return undefined
}
