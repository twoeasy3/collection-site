// Preloaded by `npm run test:sim` (node --import ./tests/sim/register.mjs):
// installs the extensionless-import resolve hook so tests and scripts can import the
// static src/racingLeague/**/data.js modules. src/sim/** itself never needs it.
import { register } from 'node:module';

register('./extless-loader.mjs', import.meta.url);
