import type { Feature, Geometry } from 'geojson';
import type { GeometryCollection, Topology } from 'topojson-specification';
import meta from './data/countries.json';
import type { RegionDef, RegionId } from './regions';

export interface Country {
  code: string;
  name: string;
  official: string;
  capital: string | null;
  regions: RegionId[];
  latlng: [number, number];
  flag: string;
}

/** A shape on the map. `code` is set when the shape is a quizzable country. */
export interface Shape {
  key: string;
  name: string;
  code: string | null;
  feature: Feature<Geometry | null>;
}

export type CountriesTopology = Topology<{ countries: GeometryCollection<{ name: string }>; land: GeometryCollection }>;

const flagUrls = import.meta.glob<string>('../node_modules/flag-icons/flags/4x3/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});
const flagFor = (code: string) => flagUrls[`../node_modules/flag-icons/flags/4x3/${code}.svg`] ?? '';

export const COUNTRIES: Country[] = meta.map((c) => ({
  code: c.code,
  name: c.name,
  official: c.official,
  capital: c.capital,
  regions: c.regions as RegionId[],
  latlng: c.latlng as [number, number],
  flag: flagFor(c.code),
}));

export const countryByCode = new Map(COUNTRIES.map((c) => [c.code, c]));

// Breakaway areas drawn as part of the country that the quiz asks about.
export const ABSORB: Record<string, string> = { 'n:Somaliland': '706', 'n:N. Cyprus': '196' };

export const geomKey = (g: { id?: string | number; properties?: { name?: string } | null }) =>
  g.id != null ? String(g.id) : `n:${g.properties?.name}`;

/** Subway-line colours (after NYC MTA and London Underground), nudged brighter where they'd vanish on black. */
export const PALETTE = [
  '#ee352e', // red
  '#ff6319', // orange
  '#fccc0a', // yellow
  '#8cc63f', // lime
  '#00a650', // green
  '#00a4a7', // teal
  '#2f6fe8', // blue
  '#7b4fe0', // violet
  '#b933ad', // magenta
  '#f49ac1', // pink
  '#b5793a', // brown
];

/** Every country in a region, or in a mix of continents, without duplicates (Russia and Türkiye sit in two). */
export const countriesFor = (region: RegionDef) => COUNTRIES.filter((c) => c.regions.some((r) => (region.members as string[]).includes(r)));
