'use strict';

const ApiError = require('../../utils/ApiError');
const { ERROR_CODES } = require('../../constants');
const { STOCK_LOCATIONS, MOVEMENT_TYPES, INVENTORY_MESSAGES } = require('./inventory.constants');
const { assertObjectId } = require('./inventory.validation');
const { normalizePagination } = require('./pagination');
const { withTransaction } = require('../../config/database');
const { serializeInventory, serializeInventoryMovement } = require('./inventory.serializer');

/**
 * Inventory business logic (Phase 06, ADR-0014).
 *
 * Owns the stock rules for a variant's Inventory record:
 * - One inventory per variant; initialize is idempotency-guarded
 *   (INVENTORY_ALREADY_EXISTS on a second INITIALIZE).
 * - Every mutation runs in ONE MongoDB transaction and appends an IMMUTABLE
 *   InventoryMovement ledger record in the same commit.
 * - Every mutation is an ATOMIC CONDITIONAL update in the repository
 *   (never read-check-update). Failures are mapped to domain codes:
 *
 *     STOCK_OUT / TRANSFER source shortfall:
 *       OFFLINE → INSUFFICIENT_STOCK
 *       ONLINE  → INSUFFICIENT_AVAILABLE_STOCK (respects reserved stock)
 *     ADJUSTMENT decrease shortfall:
 *       OFFLINE → NEGATIVE_STOCK_FORBIDDEN
 *       ONLINE  → INSUFFICIENT_AVAILABLE_STOCK
 *
 * - Inventory NEVER duplicates catalog data; it references
 *   `ProductVariant._id`. Initializing or reserving for an INACTIVE variant
 *   is rejected; existing inventory stays historically readable.
 * - The actor (`performedBy`) is ALWAYS the resolved `req.user.id` passed by
 *   the controller — never a body field.
 */
class InventoryService {
  constructor({
    inventoryRepository,
    movementRepository,
    variantRepository,
    runTransaction = withTransaction,
  }) {
    if (!inventoryRepository || typeof inventoryRepository.create !== 'function') {
      throw new Error('InventoryService requires an inventoryRepository');
    }
    if (!movementRepository || typeof movementRepository.create !== 'function') {
      throw new Error('InventoryService requires a movementRepository');
    }
    if (!variantRepository || typeof variantRepository.findById !== 'function') {
      throw new Error('InventoryService requires a variantRepository');
    }
    if (typeof runTransaction !== 'function') {
      throw new Error('InventoryService requires a runTransaction function');
    }
    this.inventoryRepository = inventoryRepository;
    this.movementRepository = movementRepository;
    this.variantRepository = variantRepository;
    this.runTransaction = runTransaction;
  }

  invalid(message) {
    return new ApiError(400, message, ERROR_CODES.INVALID_INVENTORY_OPERATION);
  }

  notFound() {
    return new ApiError(
      404,
      INVENTORY_MESSAGES.INVENTORY_NOT_FOUND,
      ERROR_CODES.INVENTORY_NOT_FOUND
    );
  }

  alreadyExists() {
    return new ApiError(
      409,
      INVENTORY_MESSAGES.INVENTORY_ALREADY_EXISTS,
      ERROR_CODES.INVENTORY_ALREADY_EXISTS
    );
  }

  insufficientStock() {
    return new ApiError(
      409,
      INVENTORY_MESSAGES.INSUFFICIENT_STOCK,
      ERROR_CODES.INSUFFICIENT_STOCK
    );
  }

  insufficientAvailable() {
    return new ApiError(
      409,
      INVENTORY_MESSAGES.INSUFFICIENT_AVAILABLE_STOCK,
      ERROR_CODES.INSUFFICIENT_AVAILABLE_STOCK
    );
  }

  negativeForbidden() {
    return new ApiError(
      409,
      INVENTORY_MESSAGES.NEGATIVE_STOCK_FORBIDDEN,
      ERROR_CODES.NEGATIVE_STOCK_FORBIDDEN
    );
  }

  variantNotFound() {
    return new ApiError(
      404,
      INVENTORY_MESSAGES.VARIANT_NOT_FOUND,
      ERROR_CODES.VARIANT_NOT_FOUND
    );
  }

  variantInactive() {
    return new ApiError(
      400,
      INVENTORY_MESSAGES.VARIANT_INACTIVE,
      ERROR_CODES.INVALID_INVENTORY_OPERATION
    );
  }

  assertActor(performedBy) {
    if (typeof performedBy !== 'string' || performedBy.length === 0) {
      throw this.invalid('performedBy is required');
    }
  }

  /**
   * Only ACTIVE variants can be initialized or reserved. The check runs
   * outside (fast fail) AND inside the transaction (consistent snapshot).
   */
  async assertVariantActive(productVariantId, session) {
    const variant = await this.variantRepository.findById(
      productVariantId,
      session ? { session } : {}
    );
    if (!variant) {
      throw this.variantNotFound();
    }
    if (!variant.isActive) {
      throw this.variantInactive();
    }
    return variant;
  }

  isDuplicateKeyError(err) {
    return Boolean(err && err.code === 11000);
  }

  async recordMovement({
    inventoryId,
    productVariantId,
    type,
    quantity,
    fromLocation = null,
    toLocation = null,
    reason = null,
    referenceType = null,
    referenceId = null,
    performedBy,
    metadata = {},
    session,
  }) {
    return this.movementRepository.create(
      {
        inventoryId,
        productVariantId,
        type,
        quantity,
        fromLocation,
        toLocation,
        reason,
        referenceType,
        referenceId,
        performedBy,
        metadata,
      },
      { session }
    );
  }

  /**
   * INITIALIZE: creates the Inventory record for a variant and seeds the
   * INITIAL_STOCK ledger. Idempotent guard — a second initialize for the
   * same variant is `409 INVENTORY_ALREADY_EXISTS` (use STOCK_IN to add).
   * The unique `productVariantId` index is the final consistency layer.
   */
  async initializeInventory({ productVariantId, onlineQuantity = 0, offlineQuantity = 0, lowStockThreshold = 0, performedBy }) {
    this.assertActor(performedBy);
    assertObjectId(productVariantId, 'productVariantId');
    await this.assertVariantActive(productVariantId);

    let inventory;
    try {
      inventory = await this.runTransaction(async (session) => {
        await this.assertVariantActive(productVariantId, session);
        const existing = await this.inventoryRepository.findByProductVariantId(productVariantId, { session });
        if (existing) {
          throw this.alreadyExists();
        }
        const created = await this.inventoryRepository.create(
          {
            productVariantId,
            onlineQuantity,
            offlineQuantity,
            reservedQuantity: 0,
            lowStockThreshold,
          },
          { session }
        );
        for (const location of STOCK_LOCATION_ORDER(onlineQuantity, offlineQuantity)) {
          await this.recordMovement({
            inventoryId: String(created._id),
            productVariantId,
            type: MOVEMENT_TYPES.INITIAL_STOCK,
            quantity: location.quantity,
            toLocation: location.name,
            performedBy,
            session,
          });
        }
        return created;
      });
    } catch (err) {
      if (this.isDuplicateKeyError(err)) {
        throw this.alreadyExists();
      }
      throw err;
    }

    return serializeInventory(inventory);
  }

  /**
   * STOCK_IN: physically increases a location. Unconditional atomic increase.
   */
  async addStock({ productVariantId, location, quantity, reason, performedBy }) {
    this.assertActor(performedBy);
    assertObjectId(productVariantId, 'productVariantId');

    const inventory = await this.runTransaction(async (session) => {
      const updated = await this.inventoryRepository.addToLocation(productVariantId, location, quantity, { session });
      if (!updated) {
        throw this.notFound();
      }
      await this.recordMovement({
        inventoryId: String(updated._id),
        productVariantId,
        type: MOVEMENT_TYPES.STOCK_IN,
        quantity,
        toLocation: location,
        reason,
        performedBy,
        session,
      });
      return updated;
    });

    return serializeInventory(inventory);
  }

  /**
   * STOCK_OUT: physically decreases a location. Atomic conditional decrease —
   * ONLINE must keep availableOnlineQuantity >= quantity (never dip below
   * reserved), OFFLINE must have the physical quantity.
   */
  async removeStock({ productVariantId, location, quantity, reason, performedBy }) {
    this.assertActor(performedBy);
    assertObjectId(productVariantId, 'productVariantId');

    const inventory = await this.runTransaction(async (session) => {
      const updated = await this.inventoryRepository.removeFromLocation(productVariantId, location, quantity, { session });
      if (!updated) {
        throw location === STOCK_LOCATIONS.ONLINE ? this.insufficientAvailable() : this.insufficientStock();
      }
      await this.recordMovement({
        inventoryId: String(updated._id),
        productVariantId,
        type: MOVEMENT_TYPES.STOCK_OUT,
        quantity,
        fromLocation: location,
        reason,
        performedBy,
        session,
      });
      return updated;
    });

    return serializeInventory(inventory);
  }

  /**
   * TRANSFER: moves quantity between ONLINE and OFFLINE. Atomic conditional —
   * the source must cover the quantity (ONLINE source respects reserved).
   */
  async transferStock({ productVariantId, fromLocation, toLocation, quantity, reason, performedBy }) {
    this.assertActor(performedBy);
    assertObjectId(productVariantId, 'productVariantId');

    const inventory = await this.runTransaction(async (session) => {
      const updated = await this.inventoryRepository.transferBetweenLocations(
        productVariantId,
        fromLocation,
        toLocation,
        quantity,
        { session }
      );
      if (!updated) {
        throw fromLocation === STOCK_LOCATIONS.ONLINE ? this.insufficientAvailable() : this.insufficientStock();
      }
      await this.recordMovement({
        inventoryId: String(updated._id),
        productVariantId,
        type: MOVEMENT_TYPES.TRANSFER,
        quantity,
        fromLocation,
        toLocation,
        reason,
        performedBy,
        session,
      });
      return updated;
    });

    return serializeInventory(inventory);
  }

  /**
   * ADJUST: corrects a location by a SIGNED delta (positive = increase,
   * negative = decrease). A decrease is an atomic conditional update; a
   * decrease that would violate the non-negative / reserved invariants fails.
   */
  async adjustStock({ productVariantId, location, quantity, reason, performedBy }) {
    this.assertActor(performedBy);
    assertObjectId(productVariantId, 'productVariantId');

    const inventory = await this.runTransaction(async (session) => {
      const updated = await this.inventoryRepository.adjustLocation(productVariantId, location, quantity, { session });
      if (!updated) {
        if (quantity < 0) {
          throw location === STOCK_LOCATIONS.ONLINE ? this.insufficientAvailable() : this.negativeForbidden();
        }
        throw this.notFound();
      }
      await this.recordMovement({
        inventoryId: String(updated._id),
        productVariantId,
        type: MOVEMENT_TYPES.ADJUSTMENT,
        quantity: Math.abs(quantity),
        fromLocation: quantity < 0 ? location : null,
        toLocation: quantity < 0 ? null : location,
        reason,
        performedBy,
        session,
      });
      return updated;
    });

    return serializeInventory(inventory);
  }

  /**
   * TRANSACTION-EMBEDDED primitive for the Returns phase (Phase 10, ADR-0018).
   *
   * Restocks `quantity` back into ONLINE availability INSIDE an already-started
   * transaction (`session` REQUIRED). Called by the returns module when a
   * return completes (return APPROVED → COMPLETED), so the stock restoration,
   * the ledger movement, and the return status change commit/roll back
   * together.
   *
   * Unlike the ADMIN API paths, this primitive does NOT run its own
   * transaction, does NOT require an ACTIVE variant (restocking an inactive or
   * out-of-catalog variant must remain possible), and does NOT serialize.
   * Enforces (within the caller's session):
   *   - existing inventory record → INVENTORY_NOT_FOUND
   *   - quantity is a positive integer
   *   - one RETURN_RESTOCK movement in the same commit
   *
   * Returns the RAW updated inventory document (not serialized) so the caller
   * can read `_id` for the ledger record.
   */
  async restockOnlineInTransaction({ productVariantId, quantity, reason = null, referenceType = null, referenceId = null, performedBy, session }) {
    if (!session) {
      throw new Error(
        'restockOnlineInTransaction requires a session — call it inside withTransaction(work)'
      );
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw this.invalid('quantity must be a positive integer');
    }
    assertObjectId(productVariantId, 'productVariantId');

    const inventory = await this.inventoryRepository.addToLocation(
      productVariantId,
      STOCK_LOCATIONS.ONLINE,
      quantity,
      { session }
    );
    if (!inventory) {
      throw this.notFound();
    }

    await this.recordMovement({
      inventoryId: String(inventory._id),
      productVariantId,
      type: MOVEMENT_TYPES.RETURN_RESTOCK,
      quantity,
      toLocation: STOCK_LOCATIONS.ONLINE,
      reason,
      referenceType,
      referenceId,
      performedBy,
      session,
    });

    return inventory;
  }

  async getInventory(productVariantId) {
    assertObjectId(productVariantId, 'productVariantId');
    const doc = await this.inventoryRepository.findByProductVariantId(productVariantId);
    if (!doc) {
      throw this.notFound();
    }
    return serializeInventory(doc);
  }

  async listInventory({ page, limit } = {}) {
    const { page: safePage, limit: safeLimit, skip } = normalizePagination({ page, limit });
    const [docs, total] = await Promise.all([
      this.inventoryRepository.findMany({}, { sort: { createdAt: -1 }, skip, limit: safeLimit }),
      this.inventoryRepository.count({}),
    ]);
    return {
      inventory: docs.map((doc) => serializeInventory(doc)),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  async getLowStock() {
    const docs = await this.inventoryRepository.findLowStock({ sort: { createdAt: -1 } });
    return docs.map((doc) => serializeInventory(doc));
  }

  async getInventoryMovements(productVariantId, { page, limit } = {}) {
    assertObjectId(productVariantId, 'productVariantId');
    const existing = await this.inventoryRepository.findByProductVariantId(productVariantId);
    if (!existing) {
      throw this.notFound();
    }
    const { page: safePage, limit: safeLimit, skip } = normalizePagination({ page, limit });
    const [docs, total] = await Promise.all([
      this.movementRepository.findManyByProductVariant(productVariantId, {
        sort: { createdAt: -1 },
        skip,
        limit: safeLimit,
      }),
      this.movementRepository.count({ productVariantId }),
    ]);
    return {
      movements: docs.map((doc) => serializeInventoryMovement(doc)),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }
}

/**
 * Orders the INITIAL_STOCK movements so the ledger is deterministic:
 * ONLINE first, then OFFLINE, skipping zero-quantity seeds.
 */
function STOCK_LOCATION_ORDER(onlineQuantity, offlineQuantity) {
  const seeds = [];
  if (onlineQuantity > 0) {
    seeds.push({ name: STOCK_LOCATIONS.ONLINE, quantity: onlineQuantity });
  }
  if (offlineQuantity > 0) {
    seeds.push({ name: STOCK_LOCATIONS.OFFLINE, quantity: offlineQuantity });
  }
  return seeds;
}

module.exports = { InventoryService };
