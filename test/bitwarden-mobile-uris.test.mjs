import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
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

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/bitwarden-mobile-uris.mjs', ...args], {
      cwd: projectRoot, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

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
  assert.deepEqual(findAndroidApps('https://ya.ru/', null), []);
  assert.throws(() => buildAndroidAppIndex(null), /relations/);
  assert.throws(() => buildAndroidAppIndex({ relations: 'wrong' }), /relations/);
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
  assert.equal(hostnameOfUri('ya.ru:8443/path'), 'ya.ru');
  assert.equal(hostnameOfUri('http://ya.ru/'), 'ya.ru');
  assert.equal(hostnameOfUri('HTTPS://YA.RU/path'), 'ya.ru');
  assert.equal(hostnameOfUri('androidapp://com.example.app'), null);
  assert.equal(hostnameOfUri('ftp://ya.ru/'), null);
  assert.equal(hostnameOfUri('mailto:a@ya.ru'), null);
  assert.equal(hostnameOfUri('https://ya.ru:bad/'), null);
  assert.equal(hostnameOfUri('https://ya.ru /'), null);
  assert.equal(hostnameOfUri('https://ya.ru%2F.evil.test/'), null);
  assert.equal(hostnameOfUri('https://ya.ru../'), 'ya.ru.');
  assert.equal(hostnameOfUri('not a url at all'), null);
  assert.equal(hostnameOfUri(''), null);
  assert.equal(normalizeHostname('WWW.Example.COM.'), 'www.example.com');
  assert.equal(normalizeHostname('example.com..'), 'example.com.');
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

  const { code, stdout, stderr } = await runCli([
    '--api-url', `http://127.0.0.1:${port}/latest.json`,
    '--json', 'https://ya.ru/', 'https://passport.ya.ru/',
  ]);
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout);
  assert.equal(result.generatedAt, '2026-12-20T09:51:54.203Z');
  assert.deepEqual(result.matches[0].apps.map((item) => item.uri), [
    'androidapp://com.example.alpha',
    'androidapp://com.example.zeta',
  ]);
  assert.deepEqual(result.matches[1].apps, []);

  const missing = await runCli(['--api-url', `http://127.0.0.1:${port}/missing.json`, 'https://ya.ru/']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /HTTP 404/);
});

test('CLI validates options, reads a saved dataset and prints plain output', async (t) => {
  const help = await runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Использование/);
  assert.equal(help.stderr, '');

  const missingSite = await runCli([]);
  assert.equal(missingSite.code, 1);
  assert.match(missingSite.stderr, /Использование/);

  const unknownOption = await runCli(['--unknown']);
  assert.equal(unknownOption.code, 1);
  assert.match(unknownOption.stderr, /Использование/);

  const root = await mkdtemp(path.join(os.tmpdir(), 'rf-mobile-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataset = path.join(root, 'dataset.json');
  await writeFile(dataset, JSON.stringify({ relations }), 'utf8');
  const plain = await runCli(['--dataset', dataset, 'https://ya.ru/', 'https://passport.ya.ru/', 'not a url']);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(plain.stderr, '');
  assert.match(plain.stdout, /androidapp:\/\/com\.example\.alpha\thttps:\/\/ya\.ru\/\.well-known\/assetlinks\.json/);
  assert.match(plain.stdout, /androidapp:\/\/com\.example\.zeta/);
  assert.match(plain.stdout, /точных связей dal_android_credentials для passport\.ya\.ru нет/);
  assert.match(plain.stdout, /не удалось разобрать HTTP\(S\) URI/);
});
