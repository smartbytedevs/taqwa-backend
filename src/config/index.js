'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Loads `.env` from the repository root into process.env.
 * Uses Node's built-in loader (Node >= 20.12.0) — no dotenv dependency.
 */
function loadEnvFile() {
  const envPath = path.resolve(__dirname, '..', '..', '.env');
  if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

loadEnvFile();

/**
 * Centralized configuration.
 *
 * Future code MUST NOT read process.env directly; it should read from this
 * module so that variables are parsed, validated, and documented in one place.
 *
 * Validation:
 * - MONGODB_URI is REQUIRED for the application (the server refuses to start
 *   without a reachable database). It throws in production (fail fast) and
 *   warns in development; running the server without it always fails clearly.
 * - BETTER_AUTH_JWKS_URL is REQUIRED in production (fail fast); in development
 *   and test it is optional and only disables authentication (protected routes
 *   reject all tokens).
 * - Future integrations (Pathao, Cloudinary, email) stay optional until their
 *   phases tighten validation.
 */
const config = {
  env: process.env.NODE_ENV || 'development',
  port: Number.parseInt(process.env.PORT, 10) || 4000,

  db: {
    uri: process.env.MONGODB_URI || '',
    // Bounded server selection timeout (ms) so a missing/unreachable database
    // fails fast at startup instead of hanging. Tune via env if needed.
    serverSelectionTimeoutMs:
      Number.parseInt(process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS, 10) || 10000,
  },

  auth: {
    // PENDING: confirm with the frontend Better Auth implementation.
    jwksUrl: process.env.BETTER_AUTH_JWKS_URL || '',
    issuer: process.env.BETTER_AUTH_ISSUER || '',
    audience: process.env.BETTER_AUTH_AUDIENCE || '',
    // Comma-separated allowlist of accepted JWS algorithms. Tokens signed with
    // any other algorithm are rejected (prevents algorithm-confusion attacks).
    algorithms: (process.env.BETTER_AUTH_ALGORITHMS || 'RS256')
      .split(',')
      .map((alg) => alg.trim())
      .filter(Boolean),
    // Leeway (seconds) for clock skew between the frontend and this backend.
    clockToleranceSeconds:
      Number.parseInt(process.env.BETTER_AUTH_CLOCK_TOLERANCE_SECONDS, 10) || 30,
  },

  users: {
    // When an authenticated request arrives with a verified identity that has
    // no application User record, auto-create a CUSTOMER user. This is the ONLY
    // automatic provisioning path: ADMIN/STAFF are never created from JWT claims
    // and must be set up by trusted application-side processes.
    autoProvisionCustomers:
      (process.env.AUTO_PROVISION_CUSTOMERS || 'true').toLowerCase() === 'true',
  },

  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
  },

  pathao: {
    clientId: process.env.PATHAO_CLIENT_ID || '',
    clientSecret: process.env.PATHAO_CLIENT_SECRET || '',
    username: process.env.PATHAO_USERNAME || '',
    password: process.env.PATHAO_PASSWORD || '',
    storeId: process.env.PATHAO_STORE_ID || '',
  },

  email: {
    host: process.env.EMAIL_HOST || '',
    port: process.env.EMAIL_PORT || '',
    user: process.env.EMAIL_USER || '',
    password: process.env.EMAIL_PASSWORD || '',
    from: process.env.EMAIL_FROM || '',
  },
};

function validate() {
  const isProd = config.env === 'production';
  const isTest = config.env === 'test';

  const missing = [];
  if (!config.db.uri) missing.push('MONGODB_URI');
  if (isProd && !config.auth.jwksUrl) missing.push('BETTER_AUTH_JWKS_URL');

  if (missing.length > 0) {
    if (isProd) {
      throw new Error(
        `Missing required environment variables: ${missing.join(', ')}`
      );
    }
    if (!isTest) {
      console.warn(
        `[config] Missing required environment variables: ${missing.join(', ')}. See .env.example.`
      );
    }
  }

  if (!isProd && !isTest && !config.auth.jwksUrl) {
    console.warn(
      '[config] BETTER_AUTH_JWKS_URL is not set. Authenticated endpoints will reject all tokens until the Better Auth JWKS URL is configured. See .env.example.'
    );
  }
}

function deepFreeze(obj) {
  Object.values(obj).forEach((value) => {
    if (value && typeof value === 'object') {
      deepFreeze(value);
    }
  });
  return Object.freeze(obj);
}

validate();

module.exports = deepFreeze(config);
