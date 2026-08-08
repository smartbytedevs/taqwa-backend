'use strict';

const mongoose = require('mongoose');
const ApiError = require('../../utils/ApiError');
const { ERROR_CODES } = require('../../constants');
const {
  PRODUCT_LIMITS,
  PRODUCT_FIELDS,
  DISCOUNT_TYPES,
  MEASUREMENT_UNITS,
  MEASUREMENT_KEY_PATTERN,
  slugify,
} = require('./product.constants');

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const IMAGE_URL_PATTERN = /^https?:\/\/\S+$/i;

function invalid(message) {
  return new ApiError(400, message, ERROR_CODES.INVALID_PRODUCT);
}

function invalidMeasurement(message) {
  return new ApiError(400, message, ERROR_CODES.INVALID_MEASUREMENT_GUIDE);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertNoUnknownKeys(data, allowlist, messagePrefix) {
  const unknownKeys = Object.keys(data).filter((key) => !allowlist.includes(key));
  if (unknownKeys.length > 0) {
    throw invalid(`${messagePrefix} unknown field(s): ${unknownKeys.join(', ')}`);
  }
}

function assertInteger(value, name, { min = null, max = null } = {}) {
  if (!Number.isInteger(value)) {
    throw invalid(`${name} must be an integer`);
  }
  if (min !== null && value < min) {
    throw invalid(`${name} must be at least ${min}`);
  }
  if (max !== null && value > max) {
    throw invalid(`${name} must be at most ${max}`);
  }
}

function normalizeImages(raw) {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalid('images must be a non-empty array of { url, alt?, sortOrder? }');
  }
  if (raw.length > PRODUCT_LIMITS.IMAGES_MAX) {
    throw invalid(`images must contain at most ${PRODUCT_LIMITS.IMAGES_MAX} items`);
  }
  return raw.map((image, index) => {
    if (!isPlainObject(image)) {
      throw invalid('each image must be an object with a url');
    }
    const url = typeof image.url === 'string' ? image.url.trim() : '';
    if (!IMAGE_URL_PATTERN.test(url)) {
      throw invalid('each image url must be a valid http(s) URL');
    }
    if (url.length > PRODUCT_LIMITS.IMAGE_URL_MAX) {
      throw invalid(`image url must be at most ${PRODUCT_LIMITS.IMAGE_URL_MAX} characters`);
    }
    let alt = image.alt === undefined ? null : image.alt;
    if (alt !== null && typeof alt !== 'string') {
      throw invalid('image alt must be a string or null');
    }
    alt = alt === null ? '' : alt.trim();
    if (alt.length > PRODUCT_LIMITS.IMAGE_ALT_MAX) {
      throw invalid(`image alt must be at most ${PRODUCT_LIMITS.IMAGE_ALT_MAX} characters`);
    }
    let sortOrder = image.sortOrder === undefined ? index : image.sortOrder;
    assertInteger(sortOrder, 'image sortOrder', {
      min: PRODUCT_LIMITS.IMAGE_SORT_ORDER_MIN,
      max: PRODUCT_LIMITS.IMAGE_SORT_ORDER_MAX,
    });
    return { url, alt, sortOrder };
  });
}

function normalizeDiscount(raw) {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (!isPlainObject(raw)) {
    throw invalid('discount must be null or { type, value }');
  }
  const type = raw.type;
  if (type !== DISCOUNT_TYPES.PERCENTAGE && type !== DISCOUNT_TYPES.FIXED) {
    throw invalid(`discount.type must be "${DISCOUNT_TYPES.PERCENTAGE}" or "${DISCOUNT_TYPES.FIXED}"`);
  }
  const value = raw.value;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalid('discount.value must be a finite number');
  }
  if (type === DISCOUNT_TYPES.PERCENTAGE) {
    if (value <= 0 || value > PRODUCT_LIMITS.DISCOUNT_PERCENT_MAX) {
      throw invalid(
        `percentage discount must be greater than 0 and at most ${PRODUCT_LIMITS.DISCOUNT_PERCENT_MAX}`
      );
    }
  } else {
    assertInteger(value, 'fixed discount.value', { min: PRODUCT_LIMITS.PRICE_MIN });
  }
  return { type, value };
}

function normalizePrice(raw, name, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) {
      throw invalid(`${name} is required`);
    }
    return undefined;
  }
  if (!Number.isInteger(raw)) {
    throw invalid(`${name} must be an integer number of minor units (paisa)`);
  }
  if (raw < PRODUCT_LIMITS.PRICE_MIN || raw > PRODUCT_LIMITS.PRICE_MAX) {
    throw invalid(
      `${name} must be between ${PRODUCT_LIMITS.PRICE_MIN} and ${PRODUCT_LIMITS.PRICE_MAX} minor units`
    );
  }
  return raw;
}

function normalizeCategoryId(raw) {
  if (raw === undefined || raw === null) {
    throw invalid('categoryId is required');
  }
  if (typeof raw !== 'string' || !OBJECT_ID_PATTERN.test(raw)) {
    throw invalid('categoryId must be a valid 24-character hex ObjectId');
  }
  return raw;
}

function assertMeasurementKeySafe(key) {
  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    key.length > PRODUCT_LIMITS.MEASUREMENT_FIELD_KEY_MAX ||
    !MEASUREMENT_KEY_PATTERN.test(key)
  ) {
    throw invalidMeasurement(
      `measurement field key "${key}" is invalid — keys must match ${MEASUREMENT_KEY_PATTERN}`
    );
  }
}

function normalizeMeasurementGuide(raw) {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (!isPlainObject(raw)) {
    throw invalidMeasurement('measurementGuide must be an object or null');
  }
  const unknownGuideKeys = Object.keys(raw).filter(
    (key) => !['unit', 'fields', 'sizes', 'imageUrl'].includes(key)
  );
  if (unknownGuideKeys.length > 0) {
    throw invalidMeasurement(
      `measurementGuide unknown field(s): ${unknownGuideKeys.join(', ')}`
    );
  }

  if (typeof raw.unit !== 'string' || !MEASUREMENT_UNITS.includes(raw.unit.toLowerCase())) {
    throw invalidMeasurement(
      `measurementGuide.unit must be one of: ${MEASUREMENT_UNITS.join(', ')}`
    );
  }
  const unit = raw.unit.toLowerCase();

  if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
    throw invalidMeasurement('measurementGuide.fields must be a non-empty array');
  }
  if (raw.fields.length > PRODUCT_LIMITS.MEASUREMENT_FIELDS_MAX) {
    throw invalidMeasurement(
      `measurementGuide.fields must contain at most ${PRODUCT_LIMITS.MEASUREMENT_FIELDS_MAX} fields`
    );
  }
  const fields = [];
  const fieldKeys = new Set();
  const fieldSortOrders = new Set();
  for (const field of raw.fields) {
    if (!isPlainObject(field)) {
      throw invalidMeasurement('each measurementGuide field must be an object');
    }
    const fieldUnknown = Object.keys(field).filter(
      (key) => !['key', 'label', 'sortOrder'].includes(key)
    );
    if (fieldUnknown.length > 0) {
      throw invalidMeasurement(
        `measurementGuide field unknown field(s): ${fieldUnknown.join(', ')}`
      );
    }
    assertMeasurementKeySafe(field.key);
    if (fieldKeys.has(field.key)) {
      throw invalidMeasurement(`duplicate measurement field key: "${field.key}"`);
    }
    fieldKeys.add(field.key);

    if (typeof field.label !== 'string' || field.label.trim().length === 0) {
      throw invalidMeasurement('each measurementGuide field needs a non-empty label');
    }
    const label = field.label.trim();
    if (label.length > PRODUCT_LIMITS.MEASUREMENT_LABEL_MAX) {
      throw invalidMeasurement(
        `measurementGuide field label must be at most ${PRODUCT_LIMITS.MEASUREMENT_LABEL_MAX} characters`
      );
    }
    if (!Number.isInteger(field.sortOrder) || field.sortOrder < 0) {
      throw invalidMeasurement('each measurementGuide field sortOrder must be a non-negative integer');
    }
    if (fieldSortOrders.has(field.sortOrder)) {
      throw invalidMeasurement('duplicate measurementGuide field sortOrder values');
    }
    fieldSortOrders.add(field.sortOrder);
    fields.push({ key: field.key, label, sortOrder: field.sortOrder });
  }

  if (!Array.isArray(raw.sizes) || raw.sizes.length === 0) {
    throw invalidMeasurement('measurementGuide.sizes must be a non-empty array');
  }
  if (raw.sizes.length > PRODUCT_LIMITS.MEASUREMENT_SIZES_MAX) {
    throw invalidMeasurement(
      `measurementGuide.sizes must contain at most ${PRODUCT_LIMITS.MEASUREMENT_SIZES_MAX} rows`
    );
  }
  const sizes = [];
  const sizeSet = new Set();
  for (const row of raw.sizes) {
    if (!isPlainObject(row)) {
      throw invalidMeasurement('each measurementGuide size row must be an object');
    }
    const rowUnknown = Object.keys(row).filter(
      (key) => !['size', 'measurements'].includes(key)
    );
    if (rowUnknown.length > 0) {
      throw invalidMeasurement(
        `measurementGuide size row unknown field(s): ${rowUnknown.join(', ')}`
      );
    }
    if (typeof row.size !== 'string' || row.size.trim().length === 0) {
      throw invalidMeasurement('each measurementGuide size row needs a non-empty size');
    }
    const size = row.size.trim();
    if (size.length > PRODUCT_LIMITS.MEASUREMENT_SIZE_MAX) {
      throw invalidMeasurement(
        `measurementGuide size must be at most ${PRODUCT_LIMITS.MEASUREMENT_SIZE_MAX} characters`
      );
    }
    if (sizeSet.has(size)) {
      throw invalidMeasurement(`duplicate measurementGuide size row: "${size}"`);
    }
    sizeSet.add(size);

    if (!isPlainObject(row.measurements)) {
      throw invalidMeasurement(`measurementGuide size "${size}" measurements must be an object`);
    }
    const measurementKeys = Object.keys(row.measurements);
    for (const key of measurementKeys) {
      if (!fieldKeys.has(key)) {
        throw invalidMeasurement(
          `measurementGuide size "${size}" references undeclared field key "${key}"`
        );
      }
    }
    // Every declared field must have a numeric value for this size
    // (measurement completeness). No missing or extra keys.
    const measurements = {};
    for (const field of fields) {
      const value = row.measurements[field.key];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw invalidMeasurement(
          `measurementGuide size "${size}" missing a numeric value for "${field.key}"`
        );
      }
      if (value <= 0 || value > PRODUCT_LIMITS.MEASUREMENT_VALUE_MAX) {
        throw invalidMeasurement(
          `measurementGuide size "${size}" value for "${field.key}" must be between 0 and ${PRODUCT_LIMITS.MEASUREMENT_VALUE_MAX}`
        );
      }
      const rounded =
        Math.round(value * 10 ** PRODUCT_LIMITS.MEASUREMENT_VALUE_PRECISION) /
        10 ** PRODUCT_LIMITS.MEASUREMENT_VALUE_PRECISION;
      measurements[field.key] = rounded;
    }
    sizes.push({ size, measurements });
  }

  let imageUrl = null;
  if (raw.imageUrl !== undefined && raw.imageUrl !== null) {
    if (typeof raw.imageUrl !== 'string' || !IMAGE_URL_PATTERN.test(raw.imageUrl.trim())) {
      throw invalidMeasurement('measurementGuide.imageUrl must be a valid http(s) URL');
    }
    imageUrl = raw.imageUrl.trim();
  }

  return { unit, fields, sizes, imageUrl };
}

function normalizeVariants(raw) {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalid('variants must be a non-empty array');
  }
  if (raw.length > PRODUCT_LIMITS.VARIANTS_MAX) {
    throw invalid(`variants must contain at most ${PRODUCT_LIMITS.VARIANTS_MAX} items`);
  }
  return raw;
}

function assertNoMongoOperators(data) {
  for (const key of Object.keys(data)) {
    if (key.startsWith('$')) {
      throw invalid(`MongoDB update operators are not allowed (found "${key}")`);
    }
  }
}

/**
 * Validates and normalizes a Product payload.
 *
 * - `partial=true` (PATCH) makes every field optional; `create` requires
 *   `name`, `categoryId`, `sellingPrice`, and `variants`.
 * - Rejects unknown/immutable keys, Mongo operators, and non-object bodies.
 * - Normalizes slugs through the single backend `slugify`.
 *
 * Returns `{ value, variants }` where `variants` is the raw variant array
 * (the variant service validates each entry). Throws 400 ApiError otherwise.
 */
function validateProductInput(body, { partial = false } = {}) {
  if (!isPlainObject(body)) {
    throw invalid('Request body must be an object');
  }
  assertNoMongoOperators(body);
  assertNoUnknownKeys(body, PRODUCT_FIELDS, 'product');

  const value = {};
  let variants;

  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim().length === 0) {
      throw invalid('name is required and must be a non-empty string');
    }
    const name = body.name.trim();
    if (name.length > PRODUCT_LIMITS.NAME_MAX) {
      throw invalid(`name must be at most ${PRODUCT_LIMITS.NAME_MAX} characters`);
    }
    value.name = name;
  } else if (!partial) {
    throw invalid('name is required');
  }

  if (body.slug !== undefined) {
    if (typeof body.slug !== 'string') {
      throw invalid('slug must be a string');
    }
    const normalized = slugify(body.slug);
    if (!normalized) {
      throw invalid('slug must contain at least one letter or number');
    }
    if (normalized.length > PRODUCT_LIMITS.SLUG_MAX) {
      throw invalid(`slug must be at most ${PRODUCT_LIMITS.SLUG_MAX} characters`);
    }
    value.slug = normalized;
  }

  if (body.description !== undefined) {
    if (body.description !== null && typeof body.description !== 'string') {
      throw invalid('description must be a string or null');
    }
    const description =
      body.description === null ? '' : body.description.trim();
    if (description.length > PRODUCT_LIMITS.DESCRIPTION_MAX) {
      throw invalid(
        `description must be at most ${PRODUCT_LIMITS.DESCRIPTION_MAX} characters`
      );
    }
    value.description = description;
  }

  if (body.categoryId !== undefined) {
    value.categoryId = normalizeCategoryId(body.categoryId);
  } else if (!partial) {
    throw invalid('categoryId is required');
  }

  if (body.images !== undefined) {
    value.images = normalizeImages(body.images);
  }

  if (body.sellingPrice !== undefined) {
    value.sellingPrice = normalizePrice(body.sellingPrice, 'sellingPrice', {
      required: false,
    });
  } else if (!partial) {
    throw invalid('sellingPrice is required');
  }

  if (body.purchasePrice !== undefined) {
    value.purchasePrice = normalizePrice(body.purchasePrice, 'purchasePrice');
  }

  if (body.discount !== undefined) {
    value.discount = normalizeDiscount(body.discount);
  }

  for (const flag of ['featured', 'newArrival', 'bestDeal']) {
    if (body[flag] !== undefined) {
      if (typeof body[flag] !== 'boolean') {
        throw invalid(`${flag} must be a boolean`);
      }
      value[flag] = body[flag];
    }
  }

  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      throw invalid('isActive must be a boolean');
    }
    value.isActive = body.isActive;
  }

  if (body.measurementGuide !== undefined) {
    value.measurementGuide = normalizeMeasurementGuide(body.measurementGuide);
  }

  if (body.variants !== undefined) {
    variants = normalizeVariants(body.variants);
  }

  return { value, variants };
}

/**
 * Cross-field structural check: a fixed discount cannot exceed the selling
 * price (percentage discounts are bounded by normalizeDiscount already).
 * Runs in the service (which knows the effective sellingPrice) and here when
 * both values arrive in the same payload.
 */
function assertDiscountWithinPrice(discount, sellingPrice) {
  if (
    discount &&
    discount.type === DISCOUNT_TYPES.FIXED &&
    sellingPrice !== undefined &&
    discount.value > sellingPrice
  ) {
    throw invalid('fixed discount cannot exceed the selling price');
  }
}

module.exports = {
  validateProductInput,
  assertDiscountWithinPrice,
  assertMeasurementKeySafe,
  isPlainObject,
  OBJECT_ID_PATTERN,
};
