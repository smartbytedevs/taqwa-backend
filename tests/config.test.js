'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const CONFIG_PATH = require.resolve('../src/config/index.js');

const ENV_KEYS = [
  'NODE_ENV',
  'MONGODB_URI',
  'MONGODB_SERVER_SELECTION_TIMEOUT_MS',
  'BETTER_AUTH_JWKS_URL',
  'BETTER_AUTH_ISSUER',
  'BETTER_AUTH_AUDIENCE',
  'BETTER_AUTH_ALGORITHMS',
  'BETTER_AUTH_CLOCK_TOLERANCE_SECONDS',
];

/**
 * Reloads the config module with a controlled environment, then restores the
 * original environment. Config is read from process.env (the built-in .env
 * loader never overrides already-set variables).
 */
function loadConfig(env) {
  const saved = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
  }
  Object.assign(process.env, env);
  delete require.cache[CONFIG_PATH];
  try {
    return require('../src/config/index.js');
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  }
}

test('config reads MONGODB_URI from the environment', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://user:pass@host:27017/taqwa',
  });
  assert.equal(config.db.uri, 'mongodb://user:pass@host:27017/taqwa');
});

test('config provides a bounded server selection timeout by default', () => {
  const config = loadConfig({ NODE_ENV: 'test' });
  assert.equal(config.db.serverSelectionTimeoutMs, 10000);
});

test('config throws in production when MONGODB_URI is missing', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'production', MONGODB_URI: '' }),
    /MONGODB_URI/
  );
});

test('config warns but does not throw in development when MONGODB_URI is missing', () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    const config = loadConfig({ NODE_ENV: 'development', MONGODB_URI: '' });
    assert.equal(config.db.uri, '');
  } finally {
    console.warn = originalWarn;
  }
  assert.ok(
    warnings.some((msg) => msg.includes('MONGODB_URI')),
    'a clear warning mentioning MONGODB_URI is emitted'
  );
});

test('config errors do not expose secret values', () => {
  let message = '';
  try {
    loadConfig({ NODE_ENV: 'production', MONGODB_URI: '' });
  } catch (err) {
    message = err.message;
  }
  assert.match(message, /MONGODB_URI/);
  assert.doesNotMatch(message, /mongodb(\+srv)?:\/\//);
});

test('config defaults the auth algorithm allowlist to RS256', () => {
  const config = loadConfig({ NODE_ENV: 'test' });
  assert.deepEqual(config.auth.algorithms, ['RS256']);
});

test('config parses the comma-separated auth algorithm allowlist', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    BETTER_AUTH_ALGORITHMS: 'RS256, ES256',
  });
  assert.deepEqual(config.auth.algorithms, ['RS256', 'ES256']);
});

test('config defaults the auth clock tolerance to 30 seconds', () => {
  const config = loadConfig({ NODE_ENV: 'test' });
  assert.equal(config.auth.clockToleranceSeconds, 30);
});

test('config throws in production when BETTER_AUTH_JWKS_URL is missing', () => {
  assert.throws(
    () =>
      loadConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://host:27017/taqwa',
        BETTER_AUTH_JWKS_URL: '',
      }),
    /BETTER_AUTH_JWKS_URL/
  );
});
