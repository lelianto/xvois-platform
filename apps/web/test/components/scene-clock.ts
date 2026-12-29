import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeAll, vi } from "vitest";

// The first import takes real time, which a test with a made-up clock does not have.
beforeAll(() => import("@/components/home/motion-features"));

/** Lets the pictures of the last moment be drawn. */
export const drawn = () => act(async () => void (await vi.advanceTimersByTimeAsync(40)));

/** Goes back to the real clock. A frame that still waits would keep every later test from drawing, so it comes first. */
export function stopClock() {
  if (vi.isFakeTimers()) act(() => void vi.runOnlyPendingTimers());
  vi.useRealTimers();
}

const watchers: Array<(visible: boolean) => void> = [];

/** Moves the scene in and out of view. */
export const see = (visible: boolean) => act(() => watchers.forEach((tell) => void tell(visible)));

/** Draws a scene with a clock that only `wait` moves. With `still`, the visitor asks for less motion. */
export async function playScene(scene: ReactElement, still = false) {
  watchers.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: still, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      near: boolean;
      constructor(tell: (entries: Array<{ isIntersecting: boolean }>) => void, options: { rootMargin: string }) {
        this.near = options.rootMargin.startsWith("100%");
        if (this.near) queueMicrotask(() => act(() => tell([{ isIntersecting: true }])));
        else watchers.push((isIntersecting) => tell([{ isIntersecting }]));
      }
      observe() {}
      disconnect() {}
    },
  );
  render(scene);
  await act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(50);
  });
}

export async function wait(seconds: number) {
  for (let part = 0; part < seconds * 5; part += 1) await act(async () => void (await vi.advanceTimersByTimeAsync(200)));
}
