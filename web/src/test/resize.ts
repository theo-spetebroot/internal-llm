/** jsdom has no layout, hence no ResizeObserver: elements are measured once, never resized. */
export function installResizeObserver(): void {
  globalThis.ResizeObserver = class {
    observe(): void {
      // Nothing is ever resized.
    }
    unobserve(): void {
      // Nothing is observed.
    }
    disconnect(): void {
      // Nothing is observed.
    }
  };
}
