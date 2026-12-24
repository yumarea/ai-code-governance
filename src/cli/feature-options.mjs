import { usageError } from '../kernel/index.mjs';

export function applyFeatureOptions(config, options) {
  const features = { ...config.features };
  for (const [flag, feature] of [['memory', 'knowledge'], ['on-demand', 'onDemand']]) {
    const value = options[flag];
    if (value === undefined) continue;
    if (!['on', 'off'].includes(value)) throw usageError('--' + flag + ' requires on or off.');
    features[feature] = value === 'on';
  }
  return { ...config, features };
}
