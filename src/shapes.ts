import type { Feature, Geometry } from 'geojson';
import { feature, merge } from 'topojson-client';
import { ABSORB, countryByCode, geomKey, type CountriesTopology, type Shape } from './data';
import meta from './data/countries.json';

/**
 * One shape per country. Geometries sharing a key are merged: absorbed breakaway areas, and atlas
 * entries that reuse a country's id (Ashmore and Cartier Is. is also "036", Australia).
 *
 * Kept out of data.ts so topojson-client stays out of the menu's bundle: only the play screen's atlas and the
 * continent build script need it.
 */
export function buildShapes(topo: CountriesTopology): Shape[] {
  const codeByGeom = new Map(meta.filter((c) => c.geom).map((c) => [c.geom!, c.code]));
  const groups = new Map<string, typeof topo.objects.countries.geometries>();
  for (const g of topo.objects.countries.geometries) {
    const key = ABSORB[geomKey(g)] ?? geomKey(g);
    groups.set(key, [...(groups.get(key) ?? []), g]);
  }
  return [...groups].map(([key, gs], i) => {
    const f = feature(topo, gs[0]) as Feature<Geometry | null>;
    if (gs.length > 1) f.geometry = merge(topo, gs as never);
    const code = codeByGeom.get(key) ?? null;
    const name = code ? countryByCode.get(code)!.name : (gs[0].properties as { name?: string } | null)?.name ?? '';
    return { key: code ?? `x${i}`, name, code, feature: f };
  });
}
