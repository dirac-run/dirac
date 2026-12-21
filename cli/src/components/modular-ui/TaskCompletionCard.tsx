import { isSuccessfulTaskCompletionCard } from "@shared/cardIdentity"
import type { Card } from "@shared/ExtensionMessage"
import { Box, Text } from "ink"
import React from "react"
import { theme } from "../../constants/theme"
import { useTerminalSize } from "../../hooks/useTerminalSize"
import { CardBody } from "./CardBody"

interface TaskCompletionCardProps {
	card: Card
	maxBodyLines?: number
	scrollOffset?: number
	suppressBody?: boolean
}

export const TaskCompletionCard: React.FC<TaskCompletionCardProps> = ({
	card,
	maxBodyLines,
	scrollOffset,
	suppressBody = false,
}) => {
	const hasBody = Boolean(card.body) && !suppressBody
	const { columns } = useTerminalSize()
	const isCompleted = isSuccessfulTaskCompletionCard(card)
	return (
		<Box
			borderColor={isCompleted ? undefined : theme.toolComplete}
			borderStyle={isCompleted ? undefined : "round"}
			flexDirection="column"
			marginBottom={isCompleted && hasBody ? 1 : 0}
			paddingX={isCompleted ? 0 : 1}
			width="100%">
			<Text bold>
				<Text color={theme.toolComplete}>☑ Task Completed</Text>
			</Text>
			{hasBody && (
				<Box marginTop={maxBodyLines === 1 ? 0 : 1} paddingLeft={isCompleted ? 0 : 1}>
					<CardBody
						body={card.body}
						maxLines={maxBodyLines}
						renderType={card.renderType}
						renderWidth={isCompleted ? Math.max(1, columns - 2) : undefined}
						scrollOffset={scrollOffset}
					/>
				</Box>
			)}
		</Box>
	)
}
