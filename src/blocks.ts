import type { Feature, MultiPolygon } from 'geojson';
import data from './data/blocks.json';
import type { ContinentId } from './regions';

/**
 * What scripts/continent-blocks.ts writes to src/data/blocks.json (`npm run data`). Rings already have d3's winding
 * (clockwise outer rings), and coordinates are rounded to 0.01°.
 */
export interface BlocksData {
  continents: Record<ContinentId, MultiPolygon>;
  other: MultiPolygon[];
}

export interface Blocks {
  continents: Map<ContinentId, Feature<MultiPolygon>>;
  /** Land in no quiz: Greenland, Antarctica, Western Sahara and the like. */
  other: Feature[];
}

let cache: Blocks | null = null;

const toFeature = (geometry: MultiPolygon): Feature<MultiPolygon> => ({ type: 'Feature', properties: {}, geometry });

/**
 * One merged shape per continent for the menu map, from the coarse atlas. Each country polygon joins its home
 * continent, except overseas parts (assigned to the continent they sit in) and Russia (split at the Urals). The
 * merging runs at build time; this only wraps the result.
 */
export function continentBlocks(): Blocks {
  if (cache) return cache;
  const { continents, other } = data as unknown as BlocksData;
  cache = {
    continents: new Map(Object.entries(continents).map(([id, g]) => [id as ContinentId, toFeature(g)])),
    other: other.map(toFeature),
  };
  return cache;
}
