import { configurationMessages } from './messages.mjs';

const supportedLanguages = new Map([
  ['en', 'en'],
  ['zh', 'zh-CN'],
  ['ja', 'ja'],
  ['ko', 'ko'],
  ['fr', 'fr'],
]);

function supportedLanguage(tag) {
  return supportedLanguages.get(String(tag ?? '').trim().toLowerCase().split('-')[0]);
}

/** Prefer the host locale, then the browser's ordered language preferences. */
export function resolveConfigurationLanguage(acceptLanguage, systemLocale) {
  const systemLanguage = supportedLanguage(systemLocale);
  if (systemLanguage) return systemLanguage;
  let bestLanguage = 'en';
  let bestWeight = 0;
  for (const entry of String(acceptLanguage ?? '').split(',').slice(0, 32)) {
    const [tag, ...parameters] = entry.trim().toLowerCase().split(';');
    const language = supportedLanguage(tag);
    const quality = parameters.find((value) => value.trim().startsWith('q='));
    const weight = quality === undefined ? 1 : Number(quality.trim().slice(2));
    if (language && weight > bestWeight && weight <= 1) {
      bestLanguage = language;
      bestWeight = weight;
    }
  }
  return bestLanguage;
}

export function translateConfiguration(locale, id, values = {}) {
  const messages = configurationMessages[locale] ?? configurationMessages.en;
  const text = messages[id] ?? configurationMessages.en[id];
  if (typeof text !== 'string') throw new Error('Unknown configuration message: ' + id);
  return text.replace(/\{([a-z]+)\}/g, (placeholder, name) => (
    Object.hasOwn(values, name) ? String(values[name]) : placeholder
  ));
}

const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escape build metadata just like the resolved language and catalog text. */
export function renderConfigurationPage(template, locale, { version = '', development = false } = {}) {
  const slots = {
    'ui-language': locale,
    'build-version': version,
    'build-channel': version ? translateConfiguration(locale, development ? 'local-development' : 'official-release') : '',
  };
  return template.replace(/\{\{([a-z0-9-]+)\}\}/g, (_, id) => {
    const text = Object.hasOwn(slots, id) ? slots[id] : translateConfiguration(locale, id);
    return text.replace(/[&<>"']/g, (char) => htmlEntities[char]);
  });
}
