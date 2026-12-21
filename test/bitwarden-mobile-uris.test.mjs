import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAndroidAppIndex,
  findAndroidApps,
  hostnameOfUri,
  legacyAndroidAppUri,
  legacyAndroidPackage,
  normalizeHostname,
} from '../scripts/bitwarden-mobile-uris.mjs';

const relations = [
  {
    type: 'dal_android_credentials', source: 'https://ya.ru', target: 'androidapp://com.example.zeta',
    evidenceUrl: 'https://ya.ru/.well-known/assetlinks.json', observedAt: '2026-12-20T09:30:00.000Z',
  },
  {
    type: 'dal_android_credentials', source: 'https://YA.RU./', target: 'androidapp://com.example.alpha',
    evidenceUrl: 'https://ya.ru/.well-known/assetlinks.json', observedAt: '2026-12-20T09:30:00.000Z',
  },
  {
    type: 'dal_android_credentials', source: 'https://ya.ru', target: 'androidapp://com.example.alpha',
    evidenceUrl: 'https://ya.ru/.well-known/assetlinks.json', observedAt: '2026-12-21T09:30:00.000Z',
  },
  {
    type: 'dal_android_credentials', source: 'https://sub.ya.ru', target: 'androidapp://com.example.sub',
    evidenceUrl: 'https://sub.ya.ru/.well-known/assetlinks.json', observedAt: '2026-12-20T09:30:00.000Z',
  },
  {
    type: 'apple_webcredentials', source: 'https://ya.ru', target: 'appleapp://ABCDE12345.com.example.app',
    evidenceUrl: 'https://ya.ru/.well-known/apple-app-site-association', observedAt: '2026-12-20T09:30:00.000Z',
  },
  {
    type: 'dal_android_credentials', source: 'https://ya.ru', target: 'androidapp://invalid',
    evidenceUrl: 'https://ya.ru/.well-known/assetlinks.json', observedAt: '2026-12-20T09:30:00.000Z',
  },
];

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Android app index uses only dal_android_credentials and exact hostnames', () => {
  const index = buildAndroidAppIndex(relations);
  assert.deepEqual(findAndroidApps('https://ya.ru/path?q=1', index).map((item) => item.uri), [
    'androidapp://com.example.alpha',
    'androidapp://com.example.zeta',
  ]);
  assert.equal(findAndroidApps('https://passport.ya.ru/', index).length, 0);
  assert.equal(findAndroidApps('https://ya.ru.evil.test/', index).length, 0);
  assert.deepEqual(findAndroidApps('https://sub.ya.ru/', index).map((item) => item.uri), [
    'androidapp://com.example.sub',
  ]);
});

test('Android app index accepts a full dataset object and keeps provenance', () => {
  const index = buildAndroidAppIndex({ relations });
  const [app] = findAndroidApps('https://ya.ru/', index);
  assert.equal(app.evidenceUrl, 'https://ya.ru/.well-known/assetlinks.json');
  assert.equal(app.observedAt, '2026-12-20T09:30:00.000Z');
  assert.deepEqual(findAndroidApps('https://www.ya.ru/', index), []);
});

test('website hostname parsing is strict about HTTP(S) and accepts scheme-less hosts', () => {
  assert.equal(hostnameOfUri('https://Example.COM.:8443/login'), 'example.com');
  assert.equal(hostnameOfUri('ya.ru'), 'ya.ru');
  assert.equal(hostnameOfUri('androidapp://com.example.app'), null);
  assert.equal(hostnameOfUri('not a url at all'), null);
  assert.equal(hostnameOfUri(''), null);
  assert.equal(normalizeHostname('WWW.Example.COM.'), 'www.example.com');
});

test('legacy Chrome android:// URI yields a Bitwarden androidapp:// URI', () => {
  const legacy = 'android://AbCdEf+/==@ru.example.app/extra/..@';
  assert.equal(legacyAndroidPackage(legacy), null);
  assert.equal(legacyAndroidPackage('android://AbCdEf+/==@ru.example.app/'), 'ru.example.app');
  assert.equal(legacyAndroidAppUri('android://AbCdEf+/==@ru.example.app/'), 'androidapp://ru.example.app');
  assert.equal(legacyAndroidAppUri('android://package-without-at.ru.example.app'), null);
  assert.equal(legacyAndroidPackage('https://example.com/?x=@ru.example.app'), null);
});

test('CLI reads latest.json and returns exact-host app URIs as JSON', async (t) => {
  const server = createServer((request, response) => {
    if (request.url === '/latest.json') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ version: '1.0.0', types: { 'dal-android': `http://127.0.0.1:${port}/dal-android.json` } }));
    } else if (request.url === '/dal-android.json') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ schemaVersion: 1, generatedAt: '2026-12-20T09:51:54.203Z', relations }));
    } else {
      response.statusCode = 404;
      response.end('not found');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();

  const child = spawn(process.execPath, [
    'scripts/bitwarden-mobile-uris.mjs', '--api-url', `http://127.0.0.1:${port}/latest.json`,
    '--json', 'https://ya.ru/', 'https://passport.ya.ru/',
  ], { cwd: projectRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve) => child.on('close', resolve));

  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout);
  assert.equal(result.generatedAt, '2026-12-20T09:51:54.203Z');
  assert.deepEqual(result.matches[0].apps.map((item) => item.uri), [
    'androidapp://com.example.alpha',
    'androidapp://com.example.zeta',
  ]);
  assert.deepEqual(result.matches[1].apps, []);
});
