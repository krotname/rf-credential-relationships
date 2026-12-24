#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const LATEST_URL = 'https://krotname.github.io/rf-credential-relationships/api/latest.json';
export const ANDROID_APP_PREFIX = 'androidapp://';

const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/;
const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HTTP_SCHEME = /^https?:/i;
const HOST_WITH_PORT = /^(?:\[[0-9a-f:.]+\]|[^/?#\s:]+):\d+(?:[/?#]|$)/i;

/** Lowercase hostname in the same form as URLs from the dataset. */
export function normalizeHostname(value) {
  if (typeof value !== 'string') return null;
  const hostname = value.trim().toLowerCase().replace(/\.$/, '');
  return hostname || null;
}

/** Returns the hostname of an HTTP(S) website URI, or null for other schemes. */
export function hostnameOfUri(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  // A scheme-less host:port is otherwise treated by URL as a custom scheme
  // such as "example.com:"; only bare hosts and host:port are prefixed here.
  const candidate = !HTTP_SCHEME.test(text) && (HOST_WITH_PORT.test(text) || !EXPLICIT_SCHEME.test(text))
    ? `https://${text}`
    : text;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return normalizeHostname(parsed.hostname);
}

/**
 * Build a hostname -> Android app URI index from dal_android_credentials relations.
 *
 * Only exact hostnames are indexed: a relation for example.ru says nothing about
 * sub.example.ru or example.com. Other relation types and malformed targets are ignored.
 */
export function buildAndroidAppIndex(input) {
  const relations = Array.isArray(input) ? input : input?.relations;
  if (!Array.isArray(relations)) {
    throw new TypeError('Ожидается массив связей или объект с полем relations');
  }
  const index = new Map();
  const seen = new Set();
  for (const relation of relations) {
    if (relation?.type !== 'dal_android_credentials') continue;
    const host = hostnameOfUri(relation.source);
    const target = relation.target;
    if (!host || typeof target !== 'string' || !target.startsWith(ANDROID_APP_PREFIX)) continue;
    if (!PACKAGE_NAME.test(target.slice(ANDROID_APP_PREFIX.length))) continue;
    const key = `${host}\u0000${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let bucket = index.get(host);
    if (!bucket) {
      bucket = [];
      index.set(host, bucket);
    }
    bucket.push({
      uri: target,
      evidenceUrl: typeof relation.evidenceUrl === 'string' ? relation.evidenceUrl : null,
      observedAt: typeof relation.observedAt === 'string' ? relation.observedAt : null,
    });
  }
  for (const bucket of index.values()) bucket.sort((left, right) => left.uri.localeCompare(right.uri));
  return index;
}

/** Returns the indexed Android URI records for the exact hostname of a website URI. */
export function findAndroidApps(websiteUri, index) {
  const host = hostnameOfUri(websiteUri);
  if (!host || !(index instanceof Map)) return [];
  return index.get(host) ?? [];
}

/** Extracts a package name from the Chrome/Google Password Manager android:// form. */
export function legacyAndroidPackage(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('android://')) return null;
  const at = uri.lastIndexOf('@');
  if (at <= 'android://'.length) return null;
  const packageName = uri.slice(at + 1).replace(/\/+$/, '');
  return PACKAGE_NAME.test(packageName) ? packageName : null;
}

/** Returns the Bitwarden Android app URI for the package in a legacy android:// URI. */
export function legacyAndroidAppUri(uri) {
  const packageName = legacyAndroidPackage(uri);
  return packageName ? `${ANDROID_APP_PREFIX}${packageName}` : null;
}

function usage() {
  return [
    'Использование: node scripts/bitwarden-mobile-uris.mjs [--json] https://site.example/path ...',
    '',
    'Показывает dal_android_credentials-связи, у которых source совпадает с hostname сайта точно.',
    'Параметры:',
    '  --json           вывести разобранный JSON',
    '  --dataset FILE   читать relationships.json или фильтр dal-android из файла, не из API',
    '  --api-url URL    исходный latest.json (по умолчанию ' + LATEST_URL + ')',
    '  -h, --help       эта справка',
  ].join('\n');
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.json();
}

async function loadRelations({ dataset, apiUrl }) {
  if (dataset) return JSON.parse(await fs.readFile(path.resolve(dataset), 'utf8'));
  const latest = await fetchJson(apiUrl);
  const typeUrl = latest?.types?.['dal-android'];
  if (typeof typeUrl !== 'string') throw new Error('В latest.json нет types["dal-android"]');
  return fetchJson(typeUrl);
}

async function main(argv = process.argv.slice(2)) {
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: 'boolean', default: false },
        dataset: { type: 'string' },
        'api-url': { type: 'string', default: LATEST_URL },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    console.error(error.message);
    console.error(usage());
    process.exitCode = 1;
    return;
  }
  const { values, positionals } = parsedArgs;
  if (values.help) {
    console.log(usage());
    return;
  }
  if (positionals.length === 0) {
    console.error(usage());
    process.exitCode = 1;
    return;
  }
  const dataset = await loadRelations({ dataset: values.dataset, apiUrl: values['api-url'] });
  const index = buildAndroidAppIndex(dataset);
  const matches = positionals.map((site) => {
    const host = hostnameOfUri(site);
    return { site, host, apps: host ? findAndroidApps(site, index) : [] };
  });
  if (values.json) {
    console.log(JSON.stringify({ generatedAt: dataset?.generatedAt ?? null, matches }, null, 2));
    return;
  }
  for (const { site, host, apps } of matches) {
    console.log(site);
    if (!host) console.log('  не удалось разобрать HTTP(S) URI');
    else if (apps.length === 0) console.log(`  точных связей dal_android_credentials для ${host} нет`);
    else for (const app of apps) console.log(`  ${app.uri}\t${app.evidenceUrl ?? ''}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
