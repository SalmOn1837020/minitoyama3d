/**
 * Solo-first + multi-select route visibility toggle:
 * - When all routes are visible: clicking a route isolates only that route.
 * - When a subset is visible: clicking an unselected route adds it; clicking a
 *   selected route removes it, or restores all routes if it was the last one shown.
 */
export function toggleLineVisibility(
  visible: ReadonlySet<string>,
  allCodes: readonly string[],
  clicked: string,
): Set<string> {
  if (allCodes.length === 0 || !allCodes.includes(clicked)) return new Set(visible);
  const allVisible = allCodes.every((c) => visible.has(c));
  if (allVisible) return new Set([clicked]);

  const next = new Set(visible);
  if (next.has(clicked)) {
    if (next.size <= 1) return new Set(allCodes);
    next.delete(clicked);
  } else {
    next.add(clicked);
  }
  return next;
}
