import { packageCreative } from './creative-package.mjs';

const [manifestPath, source, destination = 'dist/creative'] = process.argv.slice(2);
if (!manifestPath || !source) {
  throw new Error('Usage: npm run creative:pack -- manifest.json source-directory [output-directory]');
}
console.log(JSON.stringify(await packageCreative(manifestPath, source, destination)));
