'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { InventoryService } = require('../../../src/modules/inventory/inventory.service');
const { ERROR_CODES } = require('../../../src/constants');
const {
  MOVEMENT_TYPES,
  STOCK_LOCATIONS,
} = require('../../../src/modules/inventory/inventory.constants');
const {
  createMemoryVariantRepository,
  createMemoryInventoryRepository,
  createMemoryMovementRepository,
  noopTransaction,
} = require('../../helpers/inventory-stubs');

const VARIANT_ID = '507f1f77bcf86cd799439031';
const ADMIN_ID = 'usr-admin-1';

function variantDoc(overrides = {}) {
  return { _id: VARIANT_ID, isActive: true, ...overrides };
}

function makeService(overrides = {}) {
  const variantRepository = createMemoryVariantRepository([variantDoc()]);
  const inventoryRepository = createMemoryInventoryRepository();
  const movementRepository = createMemoryMovementRepository();
  const service = new InventoryService({
    inventoryRepository,
    movementRepository,
    variantRepository,
    runTransaction: noopTransaction,
    ...overrides,
  });
  return { service, variantRepository, inventoryRepository, movementRepository };
}

function expectApiError(promise, statusCode, code) {
  return assert.rejects(promise, (err) => {
    assert.equal(err.statusCode, statusCode, `HTTP ${statusCode}`);
    assert.equal(err.code, code, `code ${code}`);
    return true;
  });
}

test('initializes inventory with seeded quantities and INITIAL_STOCK ledger (ONLINE first)', async () => {
  const { service, inventoryRepository, movementRepository } = makeService();
  const result = await service.initializeInventory({
    productVariantId: VARIANT_ID,
    onlineQuantity: 20,
    offlineQuantity: 5,
    lowStockThreshold: 2,
    performedBy: ADMIN_ID,
  });

  assert.equal(result.onlineQuantity, 20);
  assert.equal(result.offlineQuantity, 5);
  assert.equal(result.reservedQuantity, 0);
  assert.equal(result.availableOnlineQuantity, 20);

  const inventory = await inventoryRepository.findByProductVariantId(VARIANT_ID);
  assert.ok(inventory, 'inventory record created');

  const movements = movementRepository.docs;
  assert.equal(movements.length, 2, 'two INITIAL_STOCK movements');
  assert.equal(movements[0].type, MOVEMENT_TYPES.INITIAL_STOCK);
  assert.equal(movements[0].toLocation, STOCK_LOCATIONS.ONLINE);
  assert.equal(movements[0].quantity, 20);
  assert.equal(movements[1].type, MOVEMENT_TYPES.INITIAL_STOCK);
  assert.equal(movements[1].toLocation, STOCK_LOCATIONS.OFFLINE);
  assert.equal(movements[1].quantity, 5);
  assert.equal(movements[0].performedBy, ADMIN_ID);
});

test('initializing with zero quantities writes no ledger movements', async () => {
  const { service, movementRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, performedBy: ADMIN_ID });
  assert.equal(movementRepository.docs.length, 0);
});

test('a second initialize is rejected with INVENTORY_ALREADY_EXISTS', async () => {
  const { service, inventoryRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, performedBy: ADMIN_ID });
  await expectApiError(
    service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 10, performedBy: ADMIN_ID }),
    409,
    ERROR_CODES.INVENTORY_ALREADY_EXISTS
  );
  assert.equal(inventoryRepository.docs.length, 1, 'no duplicate record created');
});

test('initialize rejects an unknown variant', async () => {
  const { service } = makeService();
  await expectApiError(
    service.initializeInventory({ productVariantId: '507f1f77bcf86cd799439999', performedBy: ADMIN_ID }),
    404,
    ERROR_CODES.VARIANT_NOT_FOUND
  );
});

test('initialize rejects an inactive variant', async () => {
  const { service } = makeService({
    variantRepository: createMemoryVariantRepository([variantDoc({ isActive: false })]),
  });
  await expectApiError(
    service.initializeInventory({ productVariantId: VARIANT_ID, performedBy: ADMIN_ID }),
    400,
    ERROR_CODES.INVALID_INVENTORY_OPERATION
  );
});

test('every mutation requires an actor', async () => {
  const { service } = makeService();
  await expectApiError(
    service.initializeInventory({ productVariantId: VARIANT_ID }),
    400,
    ERROR_CODES.INVALID_INVENTORY_OPERATION
  );
});

test('addStock increases the location and records a STOCK_IN movement', async () => {
  const { service, inventoryRepository, movementRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, performedBy: ADMIN_ID });
  const result = await service.addStock({
    productVariantId: VARIANT_ID,
    location: STOCK_LOCATIONS.OFFLINE,
    quantity: 10,
    reason: 'warehouse delivery',
    performedBy: ADMIN_ID,
  });
  assert.equal(result.offlineQuantity, 10);

  const movement = movementRepository.docs.find((m) => m.type === MOVEMENT_TYPES.STOCK_IN);
  assert.ok(movement, 'STOCK_IN movement recorded');
  assert.equal(movement.toLocation, STOCK_LOCATIONS.OFFLINE);
  assert.equal(movement.quantity, 10);
  assert.equal(movement.reason, 'warehouse delivery');
  assert.equal(movement.performedBy, ADMIN_ID);
});

test('addStock for a missing inventory record returns 404', async () => {
  const { service } = makeService();
  await expectApiError(
    service.addStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.ONLINE, quantity: 5, performedBy: ADMIN_ID }),
    404,
    ERROR_CODES.INVENTORY_NOT_FOUND
  );
});

test('removeStock decreases the location and records a STOCK_OUT movement', async () => {
  const { service, movementRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 20, performedBy: ADMIN_ID });
  const result = await service.removeStock({
    productVariantId: VARIANT_ID,
    location: STOCK_LOCATIONS.ONLINE,
    quantity: 5,
    reason: 'damaged',
    performedBy: ADMIN_ID,
  });
  assert.equal(result.onlineQuantity, 15);
  const movement = movementRepository.docs.find((m) => m.type === MOVEMENT_TYPES.STOCK_OUT);
  assert.equal(movement.fromLocation, STOCK_LOCATIONS.ONLINE);
  assert.equal(movement.quantity, 5);
});

test('removeStock ONLINE below reserved stock is rejected with INSUFFICIENT_AVAILABLE_STOCK', async () => {
  const { service, inventoryRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 10, performedBy: ADMIN_ID });
  const inventory = await inventoryRepository.findByProductVariantId(VARIANT_ID);
  inventory.reservedQuantity = 6;
  inventory.onlineQuantity = 10;
  await expectApiError(
    service.removeStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.ONLINE, quantity: 5, performedBy: ADMIN_ID }),
    409,
    ERROR_CODES.INSUFFICIENT_AVAILABLE_STOCK
  );
});

test('removeStock OFFLINE beyond physical quantity is rejected with INSUFFICIENT_STOCK', async () => {
  const { service } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, offlineQuantity: 2, performedBy: ADMIN_ID });
  await expectApiError(
    service.removeStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.OFFLINE, quantity: 3, performedBy: ADMIN_ID }),
    409,
    ERROR_CODES.INSUFFICIENT_STOCK
  );
});

test('transferStock moves stock in both directions', async () => {
  const { service, movementRepository } = makeService();
  await service.initializeInventory({
    productVariantId: VARIANT_ID,
    onlineQuantity: 10,
    offlineQuantity: 4,
    performedBy: ADMIN_ID,
  });

  const onlineToOffline = await service.transferStock({
    productVariantId: VARIANT_ID,
    fromLocation: STOCK_LOCATIONS.ONLINE,
    toLocation: STOCK_LOCATIONS.OFFLINE,
    quantity: 3,
    performedBy: ADMIN_ID,
  });
  assert.equal(onlineToOffline.onlineQuantity, 7);
  assert.equal(onlineToOffline.offlineQuantity, 7);

  const offlineToOnline = await service.transferStock({
    productVariantId: VARIANT_ID,
    fromLocation: STOCK_LOCATIONS.OFFLINE,
    toLocation: STOCK_LOCATIONS.ONLINE,
    quantity: 2,
    performedBy: ADMIN_ID,
  });
  assert.equal(offlineToOnline.onlineQuantity, 9);
  assert.equal(offlineToOnline.offlineQuantity, 5);

  const transfers = movementRepository.docs.filter((m) => m.type === MOVEMENT_TYPES.TRANSFER);
  assert.equal(transfers.length, 2);
  assert.equal(transfers[0].fromLocation, STOCK_LOCATIONS.ONLINE);
  assert.equal(transfers[0].toLocation, STOCK_LOCATIONS.OFFLINE);
});

test('transferStock from an empty source is rejected with the right code', async () => {
  const { service } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 2, performedBy: ADMIN_ID });
  await expectApiError(
    service.transferStock({
      productVariantId: VARIANT_ID,
      fromLocation: STOCK_LOCATIONS.ONLINE,
      toLocation: STOCK_LOCATIONS.OFFLINE,
      quantity: 3,
      performedBy: ADMIN_ID,
    }),
    409,
    ERROR_CODES.INSUFFICIENT_AVAILABLE_STOCK
  );
});

test('adjustStock applies a signed delta and records a single ADJUSTMENT movement', async () => {
  const { service, movementRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 10, performedBy: ADMIN_ID });

  const increased = await service.adjustStock({
    productVariantId: VARIANT_ID,
    location: STOCK_LOCATIONS.ONLINE,
    quantity: 4,
    performedBy: ADMIN_ID,
  });
  assert.equal(increased.onlineQuantity, 14);

  const decreased = await service.adjustStock({
    productVariantId: VARIANT_ID,
    location: STOCK_LOCATIONS.ONLINE,
    quantity: -2,
    reason: 'cycle count',
    performedBy: ADMIN_ID,
  });
  assert.equal(decreased.onlineQuantity, 12);

  const adjustments = movementRepository.docs.filter((m) => m.type === MOVEMENT_TYPES.ADJUSTMENT);
  assert.equal(adjustments.length, 2);
  assert.equal(adjustments[0].toLocation, STOCK_LOCATIONS.ONLINE);
  assert.equal(adjustments[0].quantity, 4);
  assert.equal(adjustments[1].fromLocation, STOCK_LOCATIONS.ONLINE);
  assert.equal(adjustments[1].quantity, 2);
  assert.equal(adjustments[1].reason, 'cycle count');
});

test('adjustStock ONLINE cannot decrease below reserved stock', async () => {
  const { service, inventoryRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 10, performedBy: ADMIN_ID });
  const inventory = await inventoryRepository.findByProductVariantId(VARIANT_ID);
  inventory.reservedQuantity = 8;
  await expectApiError(
    service.adjustStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.ONLINE, quantity: -3, performedBy: ADMIN_ID }),
    409,
    ERROR_CODES.INSUFFICIENT_AVAILABLE_STOCK
  );
});

test('adjustStock OFFLINE cannot decrease below zero (NEGATIVE_STOCK_FORBIDDEN)', async () => {
  const { service } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, offlineQuantity: 2, performedBy: ADMIN_ID });
  await expectApiError(
    service.adjustStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.OFFLINE, quantity: -3, performedBy: ADMIN_ID }),
    409,
    ERROR_CODES.NEGATIVE_STOCK_FORBIDDEN
  );
});

test('getInventory returns a serialized record and 404 when absent', async () => {
  const { service } = makeService();
  await expectApiError(service.getInventory(VARIANT_ID), 404, ERROR_CODES.INVENTORY_NOT_FOUND);
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 3, performedBy: ADMIN_ID });
  const result = await service.getInventory(VARIANT_ID);
  assert.equal(result.onlineQuantity, 3);
  assert.equal(result.productVariantId, VARIANT_ID);
  assert.equal(result._id, undefined, 'no raw Mongo _id serialized');
  assert.equal(result.__v, undefined);
});

test('listInventory paginates newest first', async () => {
  const secondVariant = '507f1f77bcf86cd799439032';
  const { service } = makeService({
    variantRepository: createMemoryVariantRepository([
      variantDoc(),
      variantDoc({ _id: secondVariant }),
    ]),
  });
  for (const variantId of [VARIANT_ID, secondVariant]) {
    await service.initializeInventory({ productVariantId: variantId, performedBy: ADMIN_ID });
  }
  const page = await service.listInventory({ page: 1, limit: 1 });
  assert.equal(page.pagination.total, 2);
  assert.equal(page.inventory.length, 1);
});

test('getLowStock returns only variants whose available quantity is at or below threshold', async () => {
  const { service, inventoryRepository } = makeService();
  await service.initializeInventory({
    productVariantId: VARIANT_ID,
    onlineQuantity: 2,
    lowStockThreshold: 2,
    performedBy: ADMIN_ID,
  });
  const secondVariant = '507f1f77bcf86cd799439032';
  inventoryRepository.docs.push({
    _id: 'inv-2',
    productVariantId: secondVariant,
    onlineQuantity: 100,
    offlineQuantity: 0,
    reservedQuantity: 0,
    lowStockThreshold: 5,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const low = await service.getLowStock();
  assert.equal(low.length, 1);
  assert.equal(low[0].productVariantId, VARIANT_ID);
  assert.equal(low[0].isLowStock, true);
});

test('getInventoryMovements returns only movements for that variant and requires existing inventory', async () => {
  const { service } = makeService();
  await expectApiError(
    service.getInventoryMovements(VARIANT_ID, {}),
    404,
    ERROR_CODES.INVENTORY_NOT_FOUND
  );
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 20, performedBy: ADMIN_ID });
  await service.addStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.ONLINE, quantity: 10, performedBy: ADMIN_ID });
  const result = await service.getInventoryMovements(VARIANT_ID, { page: 1, limit: 10 });
  assert.equal(result.pagination.total, 2, 'INITIAL_STOCK + STOCK_IN');
  assert.ok(
    result.movements.some((m) => m.type === MOVEMENT_TYPES.STOCK_IN && m.quantity === 10),
    'STOCK_IN movement present'
  );
});

test('full ledger audit: initialize 20 → stock-in 10 → transfer 5 → adjust −2', async () => {
  const { service, movementRepository, inventoryRepository } = makeService();
  await service.initializeInventory({ productVariantId: VARIANT_ID, onlineQuantity: 20, performedBy: ADMIN_ID });
  await service.addStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.ONLINE, quantity: 10, performedBy: ADMIN_ID });
  await service.transferStock({
    productVariantId: VARIANT_ID,
    fromLocation: STOCK_LOCATIONS.ONLINE,
    toLocation: STOCK_LOCATIONS.OFFLINE,
    quantity: 5,
    reason: 'rebalance',
    performedBy: ADMIN_ID,
  });
  await service.adjustStock({ productVariantId: VARIANT_ID, location: STOCK_LOCATIONS.OFFLINE, quantity: -2, reason: 'cycle count', performedBy: ADMIN_ID });

  const final = await inventoryRepository.findByProductVariantId(VARIANT_ID);
  assert.equal(final.onlineQuantity, 25, '20 + 10 − 5');
  assert.equal(final.offlineQuantity, 3, '5 − 2');

  const types = movementRepository.docs.map((m) => m.type);
  assert.deepEqual(types, [
    MOVEMENT_TYPES.INITIAL_STOCK,
    MOVEMENT_TYPES.STOCK_IN,
    MOVEMENT_TYPES.TRANSFER,
    MOVEMENT_TYPES.ADJUSTMENT,
  ]);
  const totalLedged = movementRepository.docs.reduce((sum, m) => sum + m.quantity, 0);
  assert.equal(totalLedged, 20 + 10 + 5 + 2);
  assert.ok(movementRepository.docs.every((m) => m.performedBy === ADMIN_ID));
});
