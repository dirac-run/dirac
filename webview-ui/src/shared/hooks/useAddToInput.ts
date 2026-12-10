import { EmptyRequest } from "@shared/proto/dirac/common"
import { useEffect, useRef } from "react"
import { UiServiceClient } from "@/shared/api/grpc-client"

/**
 * Subscribes to "Add to Dirac" events from the extension host.
 *
 * The editor context menu / keyboard shortcut ("Add to Dirac") and the terminal
 * integration send selected text to the host, which broadcasts it to every
 * active subscriber via UiService.subscribeToAddToInput. Without a subscriber
 * here, that text is silently dropped. This hook delivers the text to the
 * provided callback so the chat view can place it into the input.
 */
export const useAddToInput = (onAddToInput: (value: string) => void) => {
	const callbackRef = useRef(onAddToInput)
	callbackRef.current = onAddToInput

	useEffect(() => {
		const cleanup = UiServiceClient.subscribeToAddToInput(EmptyRequest.create({}), {
			onResponse: (message) => {
				if (message?.value) {
					callbackRef.current(message.value)
				}
			},
			onError: (error) => {
				console.error("Error in addToInput subscription:", error)
			},
			onComplete: () => {},
		})

		return cleanup
	}, [])
}
