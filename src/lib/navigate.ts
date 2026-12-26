/**
 * Client-side navigation for code outside React, such as the command registry.
 *
 * Commands used to assign `window.location.href`. That reloads the page, which
 * drops any edit still inside the vault's 2 s save debounce (#252).
 */

type Navigate = (path: string) => void;

let current: Navigate | null = null;

/** LayoutClient hands over the Next router. Returns the cleanup. */
export function registerNavigator(fn: Navigate): () => void {
  current = fn;
  return () => {
    if (current === fn) current = null;
  };
}

export function navigate(path: string): void {
  current?.(path);
}
