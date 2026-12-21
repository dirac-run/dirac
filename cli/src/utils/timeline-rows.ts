import { isSuccessfulTaskCompletionCard, isTaskCompletionCard } from "@shared/cardIdentity"
import { type DiracMessage, DiracMessageType, isFinalStatus } from "@shared/ExtensionMessage"
import { readTaskletPresentation } from "@shared/taskletPresentation"
import { cardDisplayBody, isCommunicationCardCollapsed } from "./card-body"
import { renderMarkdownLines } from "./markdown"
import { estimateVisualLineCount } from "./text-clipping"

const MESSAGE_CONTENT_COLUMNS = 4
const CARD_BODY_COLUMNS = 6

// Partitioning and scrolling measure the same message several times per frame.
const markdownMeasurements = new WeakMap<DiracMessage, { text: string; width: number; rows: number }>()

function measureMarkdownRows(message: DiracMessage, text: string, width: number): number {
	const cached = markdownMeasurements.get(message)
	if (cached?.text === text && cached.width === width) return cached.rows
	const rows = renderMarkdownLines(text, width).length
	markdownMeasurements.set(message, { text, width, rows })
	return rows
}

export function estimateTimelineMessageRows(message: DiracMessage, terminalColumns: number, suppressCardBody = false): number {
	if (message.content.type === DiracMessageType.MARKDOWN) {
		if (message.content.isReasoning) return 5
		return estimateTimelineMessageBodyRows(message, terminalColumns, suppressCardBody) + 2
	}

	if (message.content.type === DiracMessageType.CARD) {
		const card = message.content.card
		const bodyRows = estimateTimelineMessageBodyRows(message, terminalColumns, suppressCardBody)
		const interactionRows =
			!card.communication && !isFinalStatus(card.status) && (card.requireFeedback || (card.actions?.length ?? 0) > 0)
				? 1
				: 0
		const isCompletion = !card.communication && !readTaskletPresentation(card) && isTaskCompletionCard(card)
		let chromeRows = 1
		if (isCompletion) chromeRows = isSuccessfulTaskCompletionCard(card) ? (bodyRows > 0 ? 3 : 1) : 4
		return Math.max(1, chromeRows + bodyRows + interactionRows)
	}

	return 1
}

export function estimateTimelineMessageBodyRows(
	message: DiracMessage,
	terminalColumns: number,
	suppressCardBody = false,
): number {
	if (message.content.type === DiracMessageType.MARKDOWN) {
		return measureMarkdownRows(message, message.content.content, Math.max(1, terminalColumns - MESSAGE_CONTENT_COLUMNS))
	}

	if (message.content.type !== DiracMessageType.CARD || suppressCardBody) return 0
	if (isCommunicationCardCollapsed(message.content.card)) return 0
	const body = cardDisplayBody(message.content.card)
	if (!body) return 0
	const card = message.content.card
	const isCompleted = !card.communication && !readTaskletPresentation(card) && isSuccessfulTaskCompletionCard(card)
	const width = Math.max(1, terminalColumns - (isCompleted ? 2 : CARD_BODY_COLUMNS))
	return !message.content.card.communication && message.content.card.renderType === "markdown"
		? measureMarkdownRows(message, body, width)
		: estimateVisualLineCount(body, width)
}

export function calculateTimelineBodyLineBudget(
	message: DiracMessage,
	totalRowBudget: number,
	terminalColumns: number,
	suppressCardBody = false,
): number {
	const bodyRows = estimateTimelineMessageBodyRows(message, terminalColumns, suppressCardBody)
	if (bodyRows === 0) return 0

	const totalRows = estimateTimelineMessageRows(message, terminalColumns, suppressCardBody)
	const chromeRows = Math.max(0, totalRows - bodyRows)
	const unclippedBodyBudget = totalRowBudget - chromeRows
	if (unclippedBodyBudget >= bodyRows) return bodyRows

	const scrollIndicatorRows = 1
	// Completion cards have no compact renderer. A zero budget would render the entire reply without scrolling.
	const minimumBodyRows = message.content.type === DiracMessageType.CARD && isTaskCompletionCard(message.content.card) ? 1 : 0
	return Math.max(minimumBodyRows, unclippedBodyBudget - scrollIndicatorRows)
}
