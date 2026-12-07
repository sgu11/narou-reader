export function readDataAttribute(
  attribute: string,
  valid: readonly string[],
  fallback: string,
): string {
  if (typeof document === "undefined") return fallback;
  const value = document.documentElement.getAttribute(attribute);
  return value !== null && valid.includes(value) ? value : fallback;
}

export function subscribeDataAttribute(attribute: string, callback: () => void): () => void {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [attribute],
  });
  return () => observer.disconnect();
}
