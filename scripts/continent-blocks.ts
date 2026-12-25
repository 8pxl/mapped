/**
 * Build-time half of src/blocks.ts: merges the coarse (1:110m) atlas into one shape per continent. Running
 * polygon-clipping over every country took over a second of CPU on the menu, so `npm run data` does it once here and
 * writes src/data/blocks.json, which the app loads as is.
 */
import { geoArea, geoDistance } from 'd3-geo';
import type { MultiPolygon, Polygon } from 'geojson';
import polygonClipping, { type Polygon as ClipPolygon } from 'polygon-clipping';
import atlas110 from 'world-atlas/countries-110m.json';
import type { BlocksData } from '../src/blocks';
import { countryByCode, type CountriesTopology } from '../src/data';
import { CONTINENTS, type ContinentId } from '../src/regions';
import { buildShapes } from '../src/shapes';

type Point = [number, number];

/** Russia west of the Urals (roughly 60°E) is drawn as part of Europe; the rest belongs to Asia. */
const EUROPEAN_RUSSIA: ClipPolygon = [
  [
    [0, 30],
    [60, 30],
    [60, 85],
    [0, 85],
    [0, 30],
  ],
];

/** Polygons this far (radians, about 34°) from their country's centre are overseas parts, like French Guiana. */
const OVERSEAS = 0.6;

/** Coordinates are rounded to this many degrees: far below a pixel on the menu map, and it shrinks the JSON a lot. */
const STEP = 0.01;

/**
 * One merged shape per continent for the menu map, from the coarse atlas. Each country polygon joins its home
 * continent, except overseas parts (assigned to the continent they sit in) and Russia (split at the Urals).
 */
export function computeBlocks(): BlocksData {
  const parts = new Map<ContinentId, ClipPolygon[]>();
  const add = (id: ContinentId, poly: ClipPolygon) => parts.set(id, [...(parts.get(id) ?? []), poly]);
  const other: MultiPolygon[] = [];

  for (const shape of buildShapes(atlas110 as unknown as CountriesTopology)) {
    const g = shape.feature.geometry;
    if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    if (!shape.code) {
      // world-atlas rings already have d3's winding; only rounding could spoil it.
      const polys = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as Point[][][];
      const kept = polys.map(round).filter((p): p is Point[][] => p !== null);
      if (kept.length) other.push({ type: 'MultiPolygon', coordinates: kept });
      continue;
    }
    const country = countryByCode.get(shape.code)!;
    const home = country.regions[0] as ContinentId;
    for (const raw of (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as ClipPolygon[]) {
      const poly = unwrap(raw);
      if (shape.code === 'ru') {
        for (const p of polygonClipping.intersection(poly, EUROPEAN_RUSSIA)) add('europe', p);
        for (const p of polygonClipping.difference(poly, EUROPEAN_RUSSIA)) add('asia', p);
        continue;
      }
      const centre = ringCentre(poly[0] as Point[]);
      const far = geoDistance(centre, [country.latlng[1], country.latlng[0]]) > OVERSEAS;
      const where = far ? CONTINENTS.find((c) => c.boxes!.some((b) => inBox(centre, b)))?.id : null;
      add((where as ContinentId | undefined) ?? home, poly);
    }
  }

  const continents: Partial<Record<ContinentId, MultiPolygon>> = {};
  for (const def of CONTINENTS) {
    const [first, ...rest] = parts.get(def.id as ContinentId)!;
    const merged = polygonClipping.union(first, ...rest) as Point[][][];
    const coordinates = merged.map(forD3).map(round).filter((p): p is Point[][] => p !== null);
    continents[def.id as ContinentId] = { type: 'MultiPolygon', coordinates };
  }
  return { continents: continents as Record<ContinentId, MultiPolygon>, other };
}

/**
 * Snaps a polygon to the STEP grid and drops points that land on their neighbour. Returns null when the outer ring
 * collapses or rounding turns the polygon inside out (d3 would then fill the whole globe); holes that collapse are
 * left out.
 */
function round(poly: Point[][]): Point[][] | null {
  const snap = (v: number) => Math.round(v / STEP) / (1 / STEP);
  const rings: Point[][] = [];
  for (const [i, ring] of poly.entries()) {
    const out: Point[] = [];
    for (const [lon, lat] of ring) {
      const p: Point = [snap(lon), snap(lat)];
      const last = out[out.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
    }
    const first = out[0];
    const last = out[out.length - 1];
    if (out.length > 1 && (first[0] !== last[0] || first[1] !== last[1])) out.push([...first]);
    if (out.length < 4) {
      if (i === 0) return null;
      continue;
    }
    rings.push(out);
  }
  const area = geoArea({ type: 'Polygon', coordinates: rings } as Polygon);
  return area > 2 * Math.PI ? null : rings;
}

/**
 * polygon-clipping returns GeoJSON winding (counter-clockwise outer rings); d3-geo reads that as "everything but
 * this shape". Reverse rings, and check by area in case a polygon still comes out inside-out.
 */
function forD3(poly: Point[][]): Point[][] {
  const flipped = poly.map((ring) => [...ring].reverse());
  const area = geoArea({ type: 'Polygon', coordinates: flipped } as Polygon);
  return area > 2 * Math.PI ? poly : flipped;
}

/**
 * Polygons crossing the antimeridian (Fiji, eastern Russia) jump from +180° to -180° mid-ring. Planar clipping reads
 * that as a band around the whole world, so shift the western half past 180° to keep each ring continuous.
 */
function unwrap(poly: ClipPolygon): ClipPolygon {
  const lons = poly[0].map((p) => p[0]);
  if (Math.max(...lons) - Math.min(...lons) <= 180) return poly;
  return poly.map((ring) => ring.map(([lon, lat]) => [lon < 0 ? lon + 360 : lon, lat] as Point));
}

function ringCentre(ring: Point[]): Point {
  let x = 0;
  let y = 0;
  for (const [lon, lat] of ring) {
    x += lon;
    y += lat;
  }
  return [x / ring.length, y / ring.length];
}

const inBox = ([lon, lat]: Point, [[lon0, lat0], [lon1, lat1]]: [Point, Point]) => {
  const l = lon < lon0 ? lon + 360 : lon;
  return l >= lon0 && l <= lon1 && lat >= lat0 && lat <= lat1;
};
