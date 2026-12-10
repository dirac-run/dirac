import { renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const subscribeMock = vi.fn()
vi.mock("@/shared/api/grpc-client", () => ({
	UiServiceClient: {
		subscribeToAddToInput: (...args: unknown[]) => subscribeMock(...args),
	},
}))

import { useAddToInput } from "./useAddToInput"

describe("useAddToInput", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("subscribes on mount and delivers streamed values to the callback", () => {
		const onAddToInput = vi.fn()
		renderHook(() => useAddToInput(onAddToInput))

		expect(subscribeMock).toHaveBeenCalledTimes(1)
		const callbacks = subscribeMock.mock.calls[0][1]
		callbacks.onResponse({ value: "selected code" })
		expect(onAddToInput).toHaveBeenCalledWith("selected code")
	})

	it("ignores empty values", () => {
		const onAddToInput = vi.fn()
		renderHook(() => useAddToInput(onAddToInput))

		const callbacks = subscribeMock.mock.calls[0][1]
		callbacks.onResponse({})
		callbacks.onResponse({ value: "" })
		expect(onAddToInput).not.toHaveBeenCalled()
	})

	it("always uses the latest callback", () => {
		const first = vi.fn()
		const second = vi.fn()
		const { rerender } = renderHook(({ cb }) => useAddToInput(cb), { initialProps: { cb: first } })

		const callbacks = subscribeMock.mock.calls[0][1]
		rerender({ cb: second })
		callbacks.onResponse({ value: "text" })
		expect(second).toHaveBeenCalledWith("text")
		expect(first).not.toHaveBeenCalled()
	})

	it("unsubscribes on unmount", () => {
		const cleanup = vi.fn()
		subscribeMock.mockReturnValue(cleanup)
		const { unmount } = renderHook(() => useAddToInput(vi.fn()))

		unmount()
		expect(cleanup).toHaveBeenCalled()
	})
})
