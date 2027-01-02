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
type Bounds = { left: number; top: number; right: number; bottom: number };

/**
 * Build conservative endpoint union boxes once per graph snapshot. Long edges
 * crossing the viewport stay visible, as do pinned edges and unknown endpoints.
 * Results keep input order and reuse the previous array if membership is unchanged.
 */
export function createCanvasEdgeQuery<T extends CullEdge>(
  edges: T[],
  nodes: readonly CanvasEdgeCullNode[],
  isPinned: (edge: T) => boolean,
  overscanPx = 0,
): (viewport: CanvasEdgeCullViewport) => T[] {
  const nodeBounds = new Map<string, Bounds>();
  for (const node of nodes) {
    nodeBounds.set(node.id, {
      left: node.x,
      top: node.y,
      right: node.x + Math.max(0, node.width),
      bottom: node.y + Math.max(0, node.height),
    });
  }
  const edgeBounds = edges.map((edge) => {
    if (isPinned(edge)) return null;
    const source = nodeBounds.get(edge.source);
    const target = nodeBounds.get(edge.target);
    if (!source || !target) return null;
    return {
      left: Math.min(source.left, target.left),
      top: Math.min(source.top, target.top),
      right: Math.max(source.right, target.right),
      bottom: Math.max(source.bottom, target.bottom),
    };
  });
  let previous = edges;
  return (viewport) => {
    const zoom = Number(viewport.zoom);
    if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(viewport.width)) return (previous = edges);
    const margin = Math.max(0, overscanPx) / zoom;
    const left = -viewport.x / zoom - margin;
    const top = -viewport.y / zoom - margin;
    const right = (viewport.width - viewport.x) / zoom + margin;
    const bottom = (viewport.height - viewport.y) / zoom + margin;
    let next: T[] | undefined;
    let count = 0;
    for (let i = 0; i < edgeBounds.length; i++) {
      const bounds = edgeBounds[i];
      if (bounds && !(bounds.left <= right && bounds.right >= left && bounds.top <= bottom && bounds.bottom >= top))
        continue;
      const edge = edges[i]!; // edgeBounds was built from this same ordered edge array.
      // Allocate only on the first differing edge; the shared prefix is unchanged.
      if (!next && edge !== previous[count]) next = previous.slice(0, count);
      if (next) next.push(edge);
      count++;
    }
    if (next) previous = next;
    else if (count !== previous.length) previous = previous.slice(0, count);
    return previous;
  };
}
