// Builds src/data/blocks.json: one merged shape per continent for the menu map (see scripts/continent-blocks.ts).
// Run after build-data.mjs, since it reads src/data/countries.json. Vite loads the TypeScript, so the app's own
// modules (regions, countries, shapes) are used as they are.
import { writeFileSync } from 'node:fs';
import { runnerImport } from 'vite';

const { module } = await runnerImport(new URL('./continent-blocks.ts', import.meta.url).pathname, { configFile: false });
const blocks = module.computeBlocks();
const json = JSON.stringify(blocks);
writeFileSync(new URL('../src/data/blocks.json', import.meta.url), json + '\n');
console.log(`wrote ${Object.keys(blocks.continents).length} continents and ${blocks.other.length} other shapes (${(json.length / 1024).toFixed(0)} KB)`);
