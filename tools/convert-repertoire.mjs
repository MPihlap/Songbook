import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { planImport } from '../planner-import.js';
import { convertRepertoireCsv } from '../public/js/repertoire-csv.js';

const [input, output, ...extra] = process.argv.slice(2);
if (!input || input === '--help' || extra.length) {
  console.log('Usage: node tools/convert-repertoire.mjs input.csv [output.json]');
  process.exitCode = input === '--help' ? 0 : 1;
} else {
  try {
    if (output && resolve(input) === resolve(output)) throw new Error('Choose a separate JSON output file.');
    const handoff = convertRepertoireCsv(await readFile(input, 'utf8'));
    planImport({ handoff }, [], []); // Validate using the same rules as Planner's preview.
    const json = JSON.stringify(handoff, null, 2) + '\n';
    if (output) await writeFile(output, json);
    else process.stdout.write(json);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
