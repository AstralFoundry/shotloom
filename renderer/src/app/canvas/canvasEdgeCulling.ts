export type CanvasEdgeCullNode = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CanvasEdgeCullViewport = {
  /** React Flow viewport translation in screen pixels. */
  x: number;
  y: number;
  zoom: number;
  /** Canvas viewport size in screen pixels. */
  width: number;
  height: number;
};

type CullEdge = { id: string; source: string; target: string };

function intersects(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number },
) {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

/**
 * Edge culling for large canvases: keep edges whose endpoint node bounds (or
 * the area between them) intersect the visible world rect plus an overscan
 * margin. Uses the union box of both endpoint nodes, which is a conservative
 * bound for the connecting bezier, so visible curves are never dropped.
 *
 * Edges with an unknown endpoint stay visible. Callers must still keep the
 * selected edge mounted regardless of this result.
 */
export function visibleCanvasEdgeIds(
  edges: readonly CullEdge[],
  nodes: readonly CanvasEdgeCullNode[],
  viewport: CanvasEdgeCullViewport,
  overscanPx = 0,
): Set<string> {
  const visible = new Set<string>();
  const zoom = Number(viewport.zoom);
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(viewport.width)) {
    for (const edge of edges) visible.add(edge.id);
    return visible;
  }
  const margin = Math.max(0, overscanPx) / zoom;
  const world = {
    left: -viewport.x / zoom - margin,
    top: -viewport.y / zoom - margin,
    right: (viewport.width - viewport.x) / zoom + margin,
    bottom: (viewport.height - viewport.y) / zoom + margin,
  };
  const bounds = new Map<string, { left: number; top: number; right: number; bottom: number }>();
  for (const node of nodes) {
    bounds.set(node.id, {
      left: node.x,
      top: node.y,
      right: node.x + Math.max(0, node.width),
      bottom: node.y + Math.max(0, node.height),
    });
  }
  for (const edge of edges) {
    const source = bounds.get(edge.source);
    const target = bounds.get(edge.target);
    if (!source || !target) {
      visible.add(edge.id);
      continue;
    }
    const union = {
      left: Math.min(source.left, target.left),
      top: Math.min(source.top, target.top),
      right: Math.max(source.right, target.right),
      bottom: Math.max(source.bottom, target.bottom),
    };
    if (intersects(union, world)) visible.add(edge.id);
  }
  return visible;
}
