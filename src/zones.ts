import { Delaunay } from 'd3-delaunay';
import polygonClipping, { type Polygon as ClipPolygon } from 'polygon-clipping';

type Point = [number, number];
type Box = [Point, Point];

/** A point sampled from a coastline, in projected (pre-zoom) map coordinates. */
export interface Site {
  at: Point;
  /** The quizzable country it belongs to, or null for land that only claims its share of the sea. */
  code: string | null;
  /** Set for sites of zoned countries: the padded box around their island that the zone may not leave. */
  box?: Box;
}

/**
 * Seterra-style click zones for small island countries.
 *
 * Every coastline point claims the sea closest to it (a Voronoi cell). A zoned country's zone is the union of its
 * points' cells, each kept inside a padded box around its own island, so zones hug their archipelagos and never
 * overlap each other or reach past the halfway line to a neighbour's coast.
 */
export function islandZones(sites: Site[], width: number, height: number, outline?: Point[]) {
  const zones = new Map<string, Point[][][]>();
  if (sites.length < 2) return zones;
  const near = nearBoxes(sites, width, height);
  if (!near.length) return zones;
  const voronoi = Delaunay.from(near.map((s) => s.at)).voronoi([-width, -height, width * 2, height * 2]);
  const cellsByCode = new Map<string, ClipPolygon[]>();
  near.forEach((site, i) => {
    if (!site.code || !site.box) return;
    const cell = voronoi.cellPolygon(i) as Point[] | null;
    if (!cell) return;
    const clipped = clipToBox(cell, site.box);
    if (clipped.length < 3) return;
    const cells = cellsByCode.get(site.code);
    if (cells) cells.push([clipped]);
    else cellsByCode.set(site.code, [[clipped]]);
  });
  for (const [code, cells] of cellsByCode) {
    const zone = mergeCells(cells, outline);
    if (zone?.length) zones.set(code, zone);
    else if (!zone) console.warn(`island zone for ${code} left out: the merge failed`);
  }
  return zones;
}

/**
 * The sites that can shape a zone. Only the part of a cell inside its island's box is kept, and a site claims part of
 * a box only if it is the closest site to some point there. Every point of a box is within the box's diagonal of the
 * island's own sites, so a site farther than that from every box never is, and leaving it out of the Voronoi diagram
 * changes no zone. On a continent's map that is most of the coastline, which halves the time zones take.
 */
function nearBoxes(sites: Site[], width: number, height: number): Site[] {
  const boxes = new Set<Box>();
  for (const s of sites) if (s.code && s.box) boxes.add(s.box);
  if (!boxes.size) return [];
  // Mark the cells of a coarse grid over the diagram's bounds that each box's reach overlaps.
  const x0 = -width;
  const y0 = -height;
  const size = Math.max(16, Math.min(width, height) / 16);
  const cols = Math.ceil((3 * width) / size) + 1;
  const rows = Math.ceil((3 * height) / size) + 1;
  const marked = new Uint8Array(cols * rows);
  const col = (x: number) => Math.max(0, Math.min(cols - 1, Math.floor((x - x0) / size)));
  const row = (y: number) => Math.max(0, Math.min(rows - 1, Math.floor((y - y0) / size)));
  for (const [[bx0, by0], [bx1, by1]] of boxes) {
    const reach = Math.hypot(bx1 - bx0, by1 - by0);
    for (let r = row(by0 - reach); r <= row(by1 + reach); r++)
      for (let c = col(bx0 - reach); c <= col(bx1 + reach); c++) marked[r * cols + c] = 1;
  }
  return sites.filter((s) => (s.code && s.box) || marked[row(s.at[1]) * cols + col(s.at[0])]);
}

/**
 * polygon-clipping's sweep line can throw on near-coincident points ("Unable to find segment", "Infinite loop…"),
 * and whether it does depends on the exact projected coordinates, so on the screen size. Snapping the points to a
 * grid removes the slivers; if a merge still fails, try a coarser grid, and in the end leave the zone out: the
 * island itself stays clickable. A failure here must never stop the map from drawing.
 */
const SNAPS = [1 / 64, 1 / 8, 1];

function mergeCells(cells: ClipPolygon[], outline?: Point[]): Point[][][] | null {
  for (const grid of SNAPS) {
    try {
      const [first, ...rest] = cells.map((poly) => poly.map((ring) => snapRing(ring as Point[], grid)).filter((ring) => ring.length >= 3));
      if (!first?.length) return null;
      let zone = polygonClipping.union(first, ...rest.filter((p) => p.length));
      // Keep zones on the globe: never past the map's outer edge.
      if (outline) zone = polygonClipping.intersection(zone, [snapRing(outline, grid)]);
      return zone as Point[][][];
    } catch {
      // Try the next, coarser grid.
    }
  }
  return null;
}

/** Rounds a ring's points to the grid and drops the repeats that rounding makes. */
function snapRing(ring: Point[], grid: number): Point[] {
  const out: Point[] = [];
  for (const [x, y] of ring) {
    const p: Point = [Math.round(x / grid) * grid, Math.round(y / grid) * grid];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
}

export const zonePath = (zone: Point[][][]) =>
  zone.map((poly) => poly.map((ring) => `M${ring.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}Z`).join('')).join('');

/** Sutherland–Hodgman clip of a convex cell against an axis-aligned box. */
function clipToBox(poly: Point[], [[x0, y0], [x1, y1]]: Box): Point[] {
  const edges: [(p: Point) => boolean, (a: Point, b: Point) => Point][] = [
    [(p) => p[0] >= x0, (a, b) => lerpX(a, b, x0)],
    [(p) => p[0] <= x1, (a, b) => lerpX(a, b, x1)],
    [(p) => p[1] >= y0, (a, b) => lerpY(a, b, y0)],
    [(p) => p[1] <= y1, (a, b) => lerpY(a, b, y1)],
  ];
  let out = poly;
  for (const [inside, cross] of edges) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(cross(prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(cross(prev, cur));
    }
    if (!out.length) break;
  }
  return out;
}

const lerpX = (a: Point, b: Point, x: number): Point => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
const lerpY = (a: Point, b: Point, y: number): Point => [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), y];
