import { manageCompanions } from '../../../scripts/companion-install.mjs';
import { usageError } from '../../kernel/index.mjs';

function list(value) {
  if (value === undefined) return undefined;
  const ids = value.split(',').map(id => id.trim());
  if (ids.some(id => !id)) throw usageError('Expected a nonempty comma-separated list.');
  return [...new Set(ids)];
}

export function companionsCommand(action, options = {}) {
  const result = manageCompanions({ action, clients: list(options.clients), skills: list(options.id) });
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else {
    for (const entry of result.results) {
      const { client, id, status, revision, detail } = entry;
      console.log([client, id, status, revision?.slice(0, 12), detail].filter(Boolean).join(' '));
    }
    if (!result.ok) console.error('Check Git access or local changes. Existing user files are preserved. Retry with aicg companions update.');
  }
  if (!result.ok) process.exitCode = 1;
  return result;
}
