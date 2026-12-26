import { registerTools } from './sdk.js';

registerTools({
  transform(state, args) {
    const layer = state?.layers?.find((item) => item.id === args.id);
    if (!layer) throw new Error('Unknown layer');
    for (const field of ['left', 'top', 'alpha']) {
      if (!Object.hasOwn(args, field)) continue;
      const value = args[field];
      if (!Number.isFinite(value) || (field === 'alpha' && (value < 0 || value > 1))) {
        throw new Error(`Invalid ${field}`);
      }
      layer[field] = value;
    }
    return state;
  },
});
