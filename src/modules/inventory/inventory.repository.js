'use strict';

const { createBaseRepository } = require('../base/base.repository');
const { STOCK_LOCATIONS } = require('./inventory.constants');

/**
 * Maps a STOCK_LOCATIONS value to the Inventory document field it mutates.
 * The schema stores `onlineQuantity`/`offlineQuantity`; every `$inc`/filter
 * key MUST go through this map so a location can never name an arbitrary
 * field (defense-in-depth on top of the validator's allowlist).
 */
const LOCATION_TO_FIELD = {
  [STOCK_LOCATIONS.ONLINE]: 'onlineQuantity',
  [STOCK_LOCATIONS.OFFLINE]: 'offlineQuantity',
};

function locationField(location) {
  const field = LOCATION_TO_FIELD[location];
  if (!field) {
    throw new Error(`Unknown stock location: ${location}`);
  }
  return field;
}

/**
 * Inventory persistence layer (Phase 06, ADR-0014).
 *
 * Encapsulates database operations only — no authorization, business rules,
 * HTTP, or response formatting. Never calls external APIs.
 *
 * CONCURRENCY (the important part): every mutation that can run out of stock
 * (stock-out, transfer, adjustment decrease, reserve, release, consume) is an
 * ATOMIC CONDITIONAL update — `findOneAndUpdate` whose filter encodes the
 * invariant and whose `$inc` applies the delta in one server-side operation.
 * The repository NEVER reads-then-writes; a concurrent request that would
 * break an invariant gets `null` and the service maps it to an
 * INSUFFICIENT_STOCK / INSUFFICIENT_AVAILABLE_STOCK / NEGATIVE_STOCK_FORBIDDEN
 * error. This is what makes reservation/transfer races safe under MongoDB
 * document-level atomicity.
 */

function availableOnlineExpr(quantity) {
  return {
    $expr: {
      $gte: [{ $subtract: ['$onlineQuantity', '$reservedQuantity'] }, quantity],
    },
  };
}

function createInventoryRepository(model) {
  const base = createBaseRepository(model);

  return {
    ...base,

    findByProductVariantId: (productVariantId, options = {}) =>
      base.findOne({ productVariantId }, options),

    /**
     * All inventory whose DERIVED available online quantity
     * (`onlineQuantity - reservedQuantity`) is at most its low-stock
     * threshold. The `$expr` filter keeps the derived value out of storage.
     */
    findLowStock: (options = {}) =>
      model.find(
        {
          $expr: {
            $lte: [
              { $subtract: ['$onlineQuantity', '$reservedQuantity'] },
              '$lowStockThreshold',
            ],
          },
        },
        null,
        options
      ),

    /**
     * Unconditional physical increase (INITIAL_STOCK seed + STOCK_IN).
     * Returns the updated doc. Both locations always allow increases.
     */
    addToLocation: (productVariantId, location, quantity, options = {}) =>
      model.findOneAndUpdate(
        { productVariantId },
        { $inc: { [locationField(location)]: quantity } },
        { new: true, runValidators: true, ...options }
      ),

    /**
     * Conditional physical decrease (STOCK_OUT). For ONLINE the removal must
     * not push availableOnline (online - reserved) below the requested
     * quantity; for OFFLINE the physical quantity must suffice. Returns the
     * updated doc, or `null` when the condition fails (insufficient stock).
     */
    removeFromLocation: (productVariantId, location, quantity, options = {}) => {
      const field = locationField(location);
      const condition =
        field === 'onlineQuantity' ? availableOnlineExpr(quantity) : { [field]: { $gte: quantity } };
      return model.findOneAndUpdate(
        { productVariantId, ...condition },
        { $inc: { [field]: -quantity } },
        { new: true, runValidators: true, ...options }
      );
    },

    /**
     * Conditional transfer between locations (TRANSFER). The source must
     * have enough quantity (ONLINE transfers additionally respect reserved
     * stock via availableOnlineQuantity). Returns the updated doc, or `null`
     * when the source cannot cover the transfer.
     */
    transferBetweenLocations: (
      productVariantId,
      fromLocation,
      toLocation,
      quantity,
      options = {}
    ) => {
      const fromField = locationField(fromLocation);
      const toField = locationField(toLocation);
      const condition =
        fromField === 'onlineQuantity' ? availableOnlineExpr(quantity) : { [fromField]: { $gte: quantity } };
      return model.findOneAndUpdate(
        { productVariantId, ...condition },
        { $inc: { [fromField]: -quantity, [toField]: quantity } },
        { new: true, runValidators: true, ...options }
      );
    },

    /**
     * Adjustment by a SIGNED delta (ADJUSTMENT). A positive delta only
     * increases stock and is unconditional; a negative delta must not push
     * the location below zero (ONLINE: never below reserved quantity).
     * Returns the updated doc, or `null` when the decrease cannot be applied.
     */
    adjustLocation: (productVariantId, location, delta, options = {}) => {
      const field = locationField(location);
      const match = { productVariantId };
      if (delta < 0) {
        const magnitude = -delta;
        Object.assign(
          match,
          field === 'onlineQuantity' ? availableOnlineExpr(magnitude) : { [field]: { $gte: magnitude } }
        );
      }
      return model.findOneAndUpdate(
        match,
        { $inc: { [field]: delta } },
        { new: true, runValidators: true, ...options }
      );
    },

    /**
     * Atomic reservation: increments reservedQuantity ONLY while
     * availableOnlineQuantity (online - reserved) covers the amount. Returns
     * the updated doc, or `null` when availability is insufficient.
     */
    reserveOnline: (productVariantId, quantity, options = {}) =>
      model.findOneAndUpdate(
        { productVariantId, ...availableOnlineExpr(quantity) },
        { $inc: { reservedQuantity: quantity } },
        { new: true, runValidators: true, ...options }
      ),

    /**
     * Atomic release: decrements reservedQuantity ONLY while it covers the
     * amount. Returns the updated doc, or `null` on invariant failure.
     */
    releaseReserved: (productVariantId, quantity, options = {}) =>
      model.findOneAndUpdate(
        { productVariantId, reservedQuantity: { $gte: quantity } },
        { $inc: { reservedQuantity: -quantity } },
        { new: true, runValidators: true, ...options }
      ),

    /**
     * Atomic consume: decrements reservedQuantity AND onlineQuantity together
     * ONLY while reservedQuantity covers the amount. Returns the updated doc,
     * or `null` on invariant failure.
     */
    consumeReserved: (productVariantId, quantity, options = {}) =>
      model.findOneAndUpdate(
        { productVariantId, reservedQuantity: { $gte: quantity } },
        { $inc: { reservedQuantity: -quantity, onlineQuantity: -quantity } },
        { new: true, runValidators: true, ...options }
      ),
  };
}

module.exports = { createInventoryRepository, availableOnlineExpr };
