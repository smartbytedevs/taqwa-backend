'use strict';

const mongoose = require('mongoose');
const { INVENTORY_LIMITS } = require('./inventory.constants');

const { Schema } = mongoose;

function isInteger(value) {
  return Number.isInteger(value);
}

/**
 * Inventory — stock levels for ONE product variant (Phase 06, ADR-0014).
 *
 * Inventory belongs to a product variant (`productVariantId` references
 * `ProductVariant._id`) and NEVER duplicates catalog data (name/slug/
 * size/color/SKU live in the catalog). One inventory record per variant
 * (`productVariantId` unique).
 *
 * Quantities are NON-NEGATIVE integers. Zero is valid (out-of-stock).
 * Derived quantities are NEVER stored — the serializer computes:
 *
 *   availableOnlineQuantity = onlineQuantity - reservedQuantity
 *   totalPhysicalQuantity   = onlineQuantity + offlineQuantity
 *
 * Invariants (enforced by the service, never by clamping):
 *   onlineQuantity  >= 0
 *   offlineQuantity >= 0
 *   reservedQuantity >= 0
 *   reservedQuantity <= onlineQuantity
 */
const inventorySchema = new Schema(
  {
    productVariantId: {
      type: Schema.Types.ObjectId,
      ref: 'ProductVariant',
      required: true,
      unique: true,
      index: true,
    },
    onlineQuantity: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: INVENTORY_LIMITS.QUANTITY_MAX,
      validate: {
        validator: isInteger,
        message: 'onlineQuantity must be an integer',
      },
    },
    offlineQuantity: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: INVENTORY_LIMITS.QUANTITY_MAX,
      validate: {
        validator: isInteger,
        message: 'offlineQuantity must be an integer',
      },
    },
    reservedQuantity: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: INVENTORY_LIMITS.QUANTITY_MAX,
      validate: {
        validator: isInteger,
        message: 'reservedQuantity must be an integer',
      },
    },
    lowStockThreshold: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: INVENTORY_LIMITS.QUANTITY_MAX,
      validate: {
        validator: isInteger,
        message: 'lowStockThreshold must be an integer',
      },
    },
  },
  { timestamps: true }
);

// One inventory record per variant — the database-level guard for
// INITIALIZE races (the service also pre-checks and maps the duplicate key
// error to INVENTORY_ALREADY_EXISTS).
inventorySchema.index({ productVariantId: 1 }, { unique: true });

// Low-stock sweep: availableOnlineQuantity (online - reserved) is a DERIVED
// value, so the repository expresses it with an $expr filter. This index
// still helps the query locate candidates cheaply by online stock.
inventorySchema.index({ onlineQuantity: 1, lowStockThreshold: 1 });

module.exports = mongoose.model('Inventory', inventorySchema);
