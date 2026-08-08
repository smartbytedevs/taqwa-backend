'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  validateProductInput,
  assertDiscountWithinPrice,
} = require('../../../src/modules/products/product.validation');
const { ERROR_CODES } = require('../../../src/constants');

const CATEGORY_ID = '507f1f77bcf86cd799439011';

function validInput(overrides = {}) {
  return {
    name: 'Premium Abaya',
    categoryId: CATEGORY_ID,
    sellingPrice: 150000,
    variants: [{ sku: 'ABAYA-52', attributes: { size: '52' } }],
    ...overrides,
  };
}

function assertInvalid(fn, code = ERROR_CODES.INVALID_PRODUCT) {
  assert.throws(fn, (err) => {
    assert.equal(err.statusCode, 400);
    assert.equal(err.code, code);
    return true;
  });
}

test('validates a complete product payload', () => {
  const { value, variants } = validateProductInput(validInput());
  assert.equal(value.name, 'Premium Abaya');
  assert.equal(value.categoryId, CATEGORY_ID);
  assert.equal(value.sellingPrice, 150000);
  assert.equal(variants.length, 1);
});

test('rejects a non-object body', () => {
  assertInvalid(() => validateProductInput(null));
  assertInvalid(() => validateProductInput('nope'));
  assertInvalid(() => validateProductInput([1, 2]));
});

test('rejects Mongo operators and unknown keys', () => {
  assertInvalid(() => validateProductInput({ ...validInput(), $set: { role: 'ADMIN' } }));
  assertInvalid(() => validateProductInput({ ...validInput(), _id: 'hack' }));
  assertInvalid(() => validateProductInput({ ...validInput(), createdAt: '2020-01-01' }));
  assertInvalid(() => validateProductInput({ ...validInput(), stock: 5 }));
  assertInvalid(() => validateProductInput({ ...validInput(), price: 5 }));
});

test('create requires name, categoryId, and sellingPrice', () => {
  for (const partial of [
    { categoryId: CATEGORY_ID, sellingPrice: 1000, variants: [{ sku: 'X' }] },
    { name: 'X', sellingPrice: 1000, variants: [{ sku: 'X' }] },
    { name: 'X', categoryId: CATEGORY_ID, variants: [{ sku: 'X' }] },
  ]) {
    assertInvalid(() => validateProductInput(partial));
  }
  // `variants` is required by the SERVICE (VARIANTS_REQUIRED), not the validator.
  const { variants } = validateProductInput({ name: 'X', categoryId: CATEGORY_ID, sellingPrice: 1000 });
  assert.equal(variants, undefined);
});

test('rejects an empty variants array and more than the maximum', () => {
  assertInvalid(() => validateProductInput(validInput({ variants: [] })));
  const tooMany = validInput({
    variants: Array.from({ length: 51 }, (_, i) => ({ sku: `SKU-${i}` })),
  });
  assertInvalid(() => validateProductInput(tooMany));
});

test('normalizes slug through slugify and enforces its length', () => {
  const { value } = validateProductInput(validInput({ slug: '  Premium   Abayas ' }));
  assert.equal(value.slug, 'premium-abayas');
  assertInvalid(() => validateProductInput(validInput({ slug: '!!' })));
  assertInvalid(() => validateProductInput(validInput({ slug: 'a'.repeat(221) })));
});

test('prices must be integers within the minor-unit range', () => {
  assertInvalid(() => validateProductInput(validInput({ sellingPrice: 1500.5 })));
  assertInvalid(() => validateProductInput(validInput({ sellingPrice: 0 })));
  assertInvalid(() => validateProductInput(validInput({ sellingPrice: 100_000_001 })));
  assertInvalid(() => validateProductInput(validInput({ purchasePrice: '90000' })));
});

test('categoryId must be a 24-character hex ObjectId', () => {
  assertInvalid(() => validateProductInput(validInput({ categoryId: 'not-an-id' })));
});

test('discount accepts percentage and fixed types with bounds', () => {
  const percentage = validateProductInput(
    validInput({ discount: { type: 'percentage', value: 10 } })
  );
  assert.deepEqual(percentage.value.discount, { type: 'percentage', value: 10 });

  const fixed = validateProductInput(validInput({ discount: { type: 'fixed', value: 5000 } }));
  assert.deepEqual(fixed.value.discount, { type: 'fixed', value: 5000 });

  assertInvalid(() => validateProductInput(validInput({ discount: { type: 'percentage', value: 0 } })));
  assertInvalid(() => validateProductInput(validInput({ discount: { type: 'percentage', value: 101 } })));
  assertInvalid(() => validateProductInput(validInput({ discount: { type: 'fixed', value: 0.5 } })));
  assertInvalid(() => validateProductInput(validInput({ discount: { type: 'free', value: 1 } })));
});

test('flags and isActive must be booleans', () => {
  assertInvalid(() => validateProductInput(validInput({ featured: 'yes' })));
  assertInvalid(() => validateProductInput(validInput({ bestDeal: 1 })));
  assertInvalid(() => validateProductInput(validInput({ isActive: 'false' })));
});

test('measurement guide rejects an invalid unit', () => {
  assertInvalid(
    () => validateProductInput(validInput({ measurementGuide: { unit: 'm', fields: [], sizes: [] } })),
    ERROR_CODES.INVALID_MEASUREMENT_GUIDE
  );
});

test('measurement guide normalizes unit to lower case and requires fields + sizes', () => {
  const { value } = validateProductInput(
    validInput({
      measurementGuide: {
        unit: 'INCH',
        fields: [{ key: 'abayaLength', label: 'Length', sortOrder: 0 }],
        sizes: [{ size: '52', measurements: { abayaLength: 50 } }],
      },
    })
  );
  assert.equal(value.measurementGuide.unit, 'inch');
  assert.equal(value.measurementGuide.fields.length, 1);
  assert.equal(value.measurementGuide.sizes.length, 1);
});

test('measurement guide rejects duplicate field keys and duplicate sortOrders', () => {
  assertInvalid(
    () =>
      validateProductInput(
        validInput({
          measurementGuide: {
            unit: 'inch',
            fields: [
              { key: 'abayaLength', label: 'Length', sortOrder: 0 },
              { key: 'abayaLength', label: 'Length 2', sortOrder: 1 },
            ],
            sizes: [{ size: '52', measurements: { abayaLength: 50 } }],
          },
        })
      ),
    ERROR_CODES.INVALID_MEASUREMENT_GUIDE
  );

  assertInvalid(
    () =>
      validateProductInput(
        validInput({
          measurementGuide: {
            unit: 'inch',
            fields: [
              { key: 'abayaLength', label: 'Length', sortOrder: 0 },
              { key: 'bust', label: 'Bust', sortOrder: 0 },
            ],
            sizes: [{ size: '52', measurements: { abayaLength: 50, bust: 38 } }],
          },
        })
      ),
    ERROR_CODES.INVALID_MEASUREMENT_GUIDE
  );
});

test('measurement guide rejects unsafe field keys', () => {
  for (const badKey of ['1abc', 'has space', 'bust?', '$where', '']) {
    assertInvalid(
      () =>
        validateProductInput(
          validInput({
            measurementGuide: {
              unit: 'inch',
              fields: [{ key: badKey, label: 'Field', sortOrder: 0 }],
              sizes: [{ size: '52', measurements: {} }],
            },
          })
        ),
      ERROR_CODES.INVALID_MEASUREMENT_GUIDE
    );
  }
});

test('measurement guide rejects duplicate size rows', () => {
  assertInvalid(
    () =>
      validateProductInput(
        validInput({
          measurementGuide: {
            unit: 'inch',
            fields: [{ key: 'abayaLength', label: 'Length', sortOrder: 0 }],
            sizes: [
              { size: '52', measurements: { abayaLength: 50 } },
              { size: '52', measurements: { abayaLength: 51 } },
            ],
          },
        })
      ),
    ERROR_CODES.INVALID_MEASUREMENT_GUIDE
  );
});

test('measurement guide requires every declared field for every size (completeness)', () => {
  assertInvalid(
    () =>
      validateProductInput(
        validInput({
          measurementGuide: {
            unit: 'inch',
            fields: [
              { key: 'abayaLength', label: 'Length', sortOrder: 0 },
              { key: 'bust', label: 'Bust', sortOrder: 1 },
            ],
            sizes: [{ size: '52', measurements: { abayaLength: 50 } }],
          },
        })
      ),
    ERROR_CODES.INVALID_MEASUREMENT_GUIDE
  );
});

test('measurement guide rejects undeclared measurement keys and bad values', () => {
  assertInvalid(
    () =>
      validateProductInput(
        validInput({
          measurementGuide: {
            unit: 'inch',
            fields: [{ key: 'abayaLength', label: 'Length', sortOrder: 0 }],
            sizes: [{ size: '52', measurements: { bust: 38 } }],
          },
        })
      ),
    ERROR_CODES.INVALID_MEASUREMENT_GUIDE
  );

  assertInvalid(
    () =>
      validateProductInput(
        validInput({
          measurementGuide: {
            unit: 'inch',
            fields: [{ key: 'abayaLength', label: 'Length', sortOrder: 0 }],
            sizes: [{ size: '52', measurements: { abayaLength: -1 } }],
          },
        })
      ),
    ERROR_CODES.INVALID_MEASUREMENT_GUIDE
  );
});

test('measurement guide rounds values to the configured precision', () => {
  const { value } = validateProductInput(
    validInput({
      measurementGuide: {
        unit: 'inch',
        fields: [{ key: 'abayaLength', label: 'Length', sortOrder: 0 }],
        sizes: [{ size: '52', measurements: { abayaLength: 50.007 } }],
      },
    })
  );
  assert.equal(value.measurementGuide.sizes[0].measurements.abayaLength, 50.01);
});

test('partial mode makes every product field optional but still rejects unknowns', () => {
  const { value, variants } = validateProductInput({ sellingPrice: 1000 }, { partial: true });
  assert.equal(value.sellingPrice, 1000);
  assert.equal(variants, undefined);
  assertInvalid(() => validateProductInput({ stock: 1 }, { partial: true }));
});

test('assertDiscountWithinPrice rejects a fixed discount above the selling price', () => {
  assertInvalid(() => assertDiscountWithinPrice({ type: 'fixed', value: 2000 }, 1500));
  assert.doesNotThrow(() => assertDiscountWithinPrice({ type: 'fixed', value: 1500 }, 1500));
  assert.doesNotThrow(() => assertDiscountWithinPrice({ type: 'percentage', value: 90 }, 1500));
  assert.doesNotThrow(() => assertDiscountWithinPrice(null, 1500));
});
