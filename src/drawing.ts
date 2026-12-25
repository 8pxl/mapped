import { geoDistance, geoGraticule10, geoPath, geoStream, type GeoPermissibleObjects, type GeoProjection, type GeoStream } from 'd3-geo';
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson';
import type { Shape } from './data';

type Point = [number, number];
export type Box = [Point, Point];

/**
 * Everything about a map's drawing that depends only on its projection's type, rotation and clip, not on its fitted
 * scale and offset: fitting a region to another size is a uniform scale and a shift (see fitOf), so one drawing
 * serves every size. Coordinates are in the drawing's own projected space.
 */
export interface Drawn {
  /** The scale and offset of the projection it was drawn with. */
  scale: number;
  translate: Point;
  /** Path data by shape key, for every shape with something on the map. */
  d: Map<string, string>;
  /** Each drawn country's box and the centre of its largest part, so markers land on the mainland. */
  bounds: Map<string, Box>;
  centroids: Map<string, Point>;
  /** Each drawn country's largest part's size (see sizeOf), which decides whether it gets an island zone. */
  partSize: Map<string, number>;
  /** Coastline points of every shape, for the island zones. */
  sites: SiteRing[];
  sphere: string;
  graticule: string;
  /** Coastline path data, one string per grid cell (see coastTiles). */
  coast: string[];
}

/** Points sampled from one polygon's outer ring, on the visible side of the globe, as x, y pairs. */
export interface SiteRing {
  shape: Shape;
  pts: Float64Array;
}

/** Maps drawing coordinates to the map's: [x + k·px, y + k·py]. */
export interface Fit {
  k: number;
  x: number;
  y: number;
}

/** Identifies what a drawing depends on: d3 projections are fixed by their type (one per region), rotation and clip. */
export const drawingKey = (regionId: string, p: GeoProjection) => [regionId, p.rotate(), p.clipAngle(), p.precision()].join('|');

/** How to place a drawing made with another fit of the same projection. */
export function fitOf(drawn: Drawn, p: GeoProjection): Fit {
  const k = p.scale() / drawn.scale;
  const [tx, ty] = p.translate();
  return { k, x: tx - k * drawn.translate[0], y: ty - k * drawn.translate[1] };
}

export const applyFit = (f: Fit, [x, y]: Point): Point => [f.x + f.k * x, f.y + f.k * y];
export const fitBox = (f: Fit, [a, b]: Box): Box => [applyFit(f, a), applyFit(f, b)];
export const isIdentity = (f: Fit) => f.k === 1 && f.x === 0 && f.y === 0;

export const sizeOf = ([[x0, y0], [x1, y1]]: Box) => Math.max(x1 - x0, y1 - y0);

/** Side of the grid cells the coastline is cut into, in map (pre-zoom) units. */
const COAST_CELL = 48;

/**
 * Projects the coastline and cuts it into one path per grid cell. As a single path, the Eurasia-Africa ring alone
 * spans the whole map, so Chromium re-strokes all of it for every raster tile on every pan and zoom frame; pieces
 * with small boxes let it skip the ones outside a tile. Each run of points in one cell becomes an open subpath, so
 * a line crossing into the next cell is drawn in full by the cell it starts in. Rings that never leave their cell
 * stay closed. With round caps the cut ends overlap exactly where the round join used to be.
 */
function coastTiles(land: GeoPermissibleObjects, projection: GeoProjection): string[] {
  const cells = new Map<number, string[]>();
  const f = (v: number) => Math.round(v * 1000) / 1000;
  const cellOf = (x: number, y: number) => Math.floor(x / COAST_CELL) * 65536 + Math.floor(y / COAST_CELL);
  let cell = 0;
  let run = '';
  let x0 = 0;
  let y0 = 0;
  let cut = false;
  const flush = () => {
    // A run is only a moveTo when a ring is closed right after it crosses into a new cell.
    if (!run.includes('L') && !run.endsWith('Z')) return void (run = '');
    let list = cells.get(cell);
    if (!list) cells.set(cell, (list = []));
    list.push(run);
    run = '';
  };
  geoPath(projection, {
    moveTo(x, y) {
      flush();
      [x0, y0, cut] = [x, y, false];
      cell = cellOf(x, y);
      run = `M${f(x)},${f(y)}`;
    },
    lineTo(x, y) {
      run += `L${f(x)},${f(y)}`;
      const c = cellOf(x, y);
      if (c === cell) return;
      flush();
      cut = true;
      cell = c;
      run = `M${f(x)},${f(y)}`;
    },
    closePath() {
      if (cut) this.lineTo(x0, y0);
      else run += 'Z';
      flush();
    },
    arc() {},
    beginPath() {},
  })(land);
  return [...cells.values()].map((runs) => runs.join(''));
}

/** Coastline points kept per polygon ring for the island zones. */
const SITES_PER_RING = 30;

/**
 * Projects every shape once. Path data, boxes and centres come out of the same pass: projecting the detailed atlas
 * is most of the cost of drawing a map, and asking d3 for a shape's bounds and centroid projects it twice more.
 */
export function draw(shapes: Shape[], land: GeoPermissibleObjects, projection: GeoProjection): Drawn {
  const path = geoPath(projection);
  const drawn: Drawn = {
    scale: projection.scale(),
    translate: projection.translate() as Point,
    d: new Map(),
    bounds: new Map(),
    centroids: new Map(),
    partSize: new Map(),
    sites: [],
    sphere: path({ type: 'Sphere' }) ?? '',
    graticule: path(geoGraticule10()) ?? '',
    coast: coastTiles(land, projection),
  };
  const sink = new Sink();
  const stream = projection.stream(sink);
  for (const shape of shapes) {
    const g = shape.feature.geometry;
    if (!g) continue;
    if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') {
      const d = path(shape.feature as Feature);
      if (!d) continue;
      drawn.d.set(shape.key, d);
      if (!shape.code) continue;
      drawn.bounds.set(shape.code, path.bounds(shape.feature as Feature));
      drawn.centroids.set(shape.code, path.centroid(shape.feature as Feature));
      continue;
    }
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const largest = largestPart(g);
    sink.startShape();
    let part: { box: Box; centroid: Point } | null = null;
    for (let i = 0; i < polys.length; i++) {
      sink.startPart();
      geoStream({ type: 'Polygon', coordinates: polys[i] }, stream);
      sink.endPart();
      if (i === largest) part = { box: sink.partBox(), centroid: sink.partCentroid() };
    }
    const d = sink.result();
    if (!d) continue;
    drawn.d.set(shape.key, d);
    if (!shape.code) continue;
    drawn.bounds.set(shape.code, sink.shapeBox());
    drawn.centroids.set(shape.code, part!.centroid);
    drawn.partSize.set(shape.code, sizeOf(part!.box));
  }
  drawn.sites = sampleSites(shapes, projection);
  return drawn;
}

/** Samples up to SITES_PER_RING points of each polygon's outer ring, leaving out the far side of an azimuthal view. */
function sampleSites(shapes: Shape[], projection: GeoProjection): SiteRing[] {
  const clip = projection.clipAngle();
  const [lon, lat] = projection.rotate();
  // Azimuthal views hide the far hemisphere; points there would project onto the visible disc.
  // An unclipped projection reports a clip angle of 0.
  const visible = (p: Point) => !clip || geoDistance(p, [-lon, -lat]) < (clip * Math.PI) / 180 - 0.01;
  const out: SiteRing[] = [];
  for (const shape of shapes) {
    const g = shape.feature.geometry;
    if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    for (const poly of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) {
      const ring = poly[0];
      const step = Math.max(1, Math.ceil(ring.length / SITES_PER_RING));
      const pts: number[] = [];
      for (let i = 0; i < ring.length; i += step) {
        const lonlat = ring[i] as Point;
        const p = visible(lonlat) ? projection(lonlat) : null;
        if (p) pts.push(p[0], p[1]);
      }
      out.push({ shape, pts: Float64Array.from(pts) });
    }
  }
  return out;
}

/** The index of a shape's biggest polygon, by the planar area of its outer ring in degrees. */
function largestPart(g: Polygon | MultiPolygon): number {
  if (g.type !== 'MultiPolygon') return 0;
  const area = (ring: Position[]) => {
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
    return Math.abs(a);
  };
  let best = 0;
  for (let i = 1; i < g.coordinates.length; i++) if (area(g.coordinates[i][0]) > area(g.coordinates[best][0])) best = i;
  return best;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * A projection stream sink that writes path data exactly as d3's geoPath does (three decimals), while keeping the
 * box of the whole shape and the box and centroid of the current part, computed as d3's path.bounds and
 * path.centroid would be.
 */
class Sink implements GeoStream {
  private s = '';
  private line = NaN;
  private pt = NaN;
  private sx0 = Infinity;
  private sy0 = Infinity;
  private sx1 = -Infinity;
  private sy1 = -Infinity;
  private px0 = Infinity;
  private py0 = Infinity;
  private px1 = -Infinity;
  private py1 = -Infinity;
  // Centroid sums, as d3's centroid stream keeps them: points, lines, then areas.
  private X0 = 0;
  private Y0 = 0;
  private Z0 = 0;
  private X1 = 0;
  private Y1 = 0;
  private Z1 = 0;
  private X2 = 0;
  private Y2 = 0;
  private Z2 = 0;
  private x00 = 0;
  private y00 = 0;
  private x0 = 0;
  private y0 = 0;

  startShape() {
    this.s = '';
    this.sx0 = this.sy0 = Infinity;
    this.sx1 = this.sy1 = -Infinity;
  }

  startPart() {
    this.px0 = this.py0 = Infinity;
    this.px1 = this.py1 = -Infinity;
    this.X0 = this.Y0 = this.Z0 = this.X1 = this.Y1 = this.Z1 = this.X2 = this.Y2 = this.Z2 = 0;
  }

  polygonStart() {
    this.line = 0;
  }

  polygonEnd() {
    this.line = NaN;
  }

  lineStart() {
    this.pt = 0;
  }

  lineEnd() {
    if (this.line === 0) {
      this.s += 'Z';
      // A ring closes back on its first point.
      if (this.pt === 1) this.ringPoint(this.x00, this.y00);
    }
    this.pt = NaN;
  }

  sphere() {}

  point(x: number, y: number) {
    this.s += `${this.pt === 0 ? 'M' : 'L'}${round(x)},${round(y)}`;
    if (x < this.px0) this.px0 = x;
    if (x > this.px1) this.px1 = x;
    if (y < this.py0) this.py0 = y;
    if (y > this.py1) this.py1 = y;
    if (this.pt === 0) {
      this.pt = 1;
      this.X0 += x;
      this.Y0 += y;
      this.Z0++;
      this.x00 = this.x0 = x;
      this.y00 = this.y0 = y;
    } else this.ringPoint(x, y);
  }

  private ringPoint(x: number, y: number) {
    const { x0, y0 } = this;
    const dx = x - x0;
    const dy = y - y0;
    let z = Math.sqrt(dx * dx + dy * dy);
    this.X1 += (z * (x0 + x)) / 2;
    this.Y1 += (z * (y0 + y)) / 2;
    this.Z1 += z;
    z = y0 * x - x0 * y;
    this.X2 += z * (x0 + x);
    this.Y2 += z * (y0 + y);
    this.Z2 += z * 3;
    this.X0 += x;
    this.Y0 += y;
    this.Z0++;
    this.x0 = x;
    this.y0 = y;
  }

  /** Ends a part, folding its box into the shape's. */
  endPart() {
    if (this.px0 < this.sx0) this.sx0 = this.px0;
    if (this.py0 < this.sy0) this.sy0 = this.py0;
    if (this.px1 > this.sx1) this.sx1 = this.px1;
    if (this.py1 > this.sy1) this.sy1 = this.py1;
  }

  partBox(): Box {
    return [[this.px0, this.py0], [this.px1, this.py1]];
  }

  partCentroid(): Point {
    const { X0, Y0, Z0, X1, Y1, Z1, X2, Y2, Z2 } = this;
    return Z2 ? [X2 / Z2, Y2 / Z2] : Z1 ? [X1 / Z1, Y1 / Z1] : Z0 ? [X0 / Z0, Y0 / Z0] : [NaN, NaN];
  }

  shapeBox(): Box {
    return [[this.sx0, this.sy0], [this.sx1, this.sy1]];
  }

  result() {
    return this.s || null;
  }
}
