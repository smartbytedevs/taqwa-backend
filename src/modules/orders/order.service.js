'use strict';

const crypto = require('crypto');
const ApiError = require('../../utils/ApiError');
const { ERROR_CODES } = require('../../constants');
const { withTransaction } = require('../../config/database');
const { assertObjectId } = require('./order.validation');
const { serializeCustomerOrder } = require('./order.serializer');
const { normalizePagination } = require('../../utils/pagination');
const { classifyDeliveryZone } = require('./delivery');
const { canTransition } = require('./order.state-machine');
const {
  ORDER_STATUSES,
  ORDER_MESSAGES,
  DELIVERY_FEES_MINOR_UNITS,
  ORDER_LIMITS,
} = require('./order.constants');
const { NOTIFICATION_EVENT_TYPES } = require('../notifications/notification.constants');
const { createMaybeNotify } = require('../notifications/notification.service');

/**
 * Order business logic — customer surface (Phase 07, ADR-0015).
 *
 * Checkout runs in ONE MongoDB transaction: idempotency check → cart load →
 * catalog validation → price snapshots → zone/fee derivation → per-line ONLINE
 * stock reservation (via ReservationService.createReservationInTransaction,
 * `referenceType: 'ORDER'`, `referenceId = orderId`) → order + embedded item
 * creation → cart clear. Any failure rolls everything back — no partial
 * orders, no leaked reservations.
 *
 * Customer scoping is enforced HERE: every customer query filters on
 * `customerId`, and a cross-customer order read resolves as ORDER_NOT_FOUND
 * (never 403) to avoid leaking order existence.
 *
 * Idempotency: the `Idempotency-Key` header + unique compound index
 * `{customerId, idempotencyKey}`. A retry returns the original order; a retry
 * with a DIFFERENT request body (fingerprint mismatch) → ORDER_IDEMPOTENCY_CONFLICT.
 */
class OrderService {
  constructor({
    orderRepository,
    cartRepository,
    productRepository,
    variantRepository,
    reservationService,
    courierService = null,
    notificationService = null,
    runTransaction = withTransaction,
  }) {
    if (!orderRepository || typeof orderRepository.transitionStatus !== 'function') {
      throw new Error('OrderService requires an orderRepository');
    }
    if (!cartRepository || typeof cartRepository.findByCustomer !== 'function') {
      throw new Error('OrderService requires a cartRepository');
    }
    if (!productRepository || typeof productRepository.findById !== 'function') {
      throw new Error('OrderService requires a productRepository');
    }
    if (!variantRepository || typeof variantRepository.findById !== 'function') {
      throw new Error('OrderService requires a variantRepository');
    }
    if (
      !reservationService ||
      typeof reservationService.createReservationInTransaction !== 'function' ||
      typeof reservationService.releaseReservationsInTransaction !== 'function'
    ) {
      throw new Error('OrderService requires a reservationService');
    }
    if (typeof runTransaction !== 'function') {
      throw new Error('OrderService requires a runTransaction function');
    }
    this.orderRepository = orderRepository;
    this.cartRepository = cartRepository;
    this.productRepository = productRepository;
    this.variantRepository = variantRepository;
    this.reservationService = reservationService;
    this.courierService = courierService;
    this.notificationService = notificationService;
    this.maybeNotify = createMaybeNotify(notificationService);
    this.runTransaction = runTransaction;
  }

  /**
   * Best-effort courier cancellation after an order is cancelled. A provider
   * failure must NEVER roll back the order cancellation — the shipment keeps a
   * CANCELLATION_FAILED status and stays actionable via the admin UI.
   */
  async maybeCancelCourierShipment({ orderId, performedBy }) {
    if (!this.courierService) {
      return;
    }
    try {
      await this.courierService.cancelForOrder({ orderId, performedBy });
    } catch (err) {
      console.error('[courier] cancel for order failed', { orderId, error: err.message });
    }
  }

  /**
   * Sanitized notification payload for an order (Phase 11, ADR-0019). Builds a
   * SAFE subset of the order document — order templates only ever see these
   * fields, never the raw mongoose doc (no internal refs, no reservations).
   */
  buildOrderNotificationData(order) {
    return {
      entityRef: String(order._id),
      order: {
        orderNumber: order.orderNumber,
        status: order.status,
        paymentMethod: order.paymentMethod,
        grandTotalMinorUnits: order.totals ? order.totals.grandTotalMinorUnits : null,
        deliveryFeeMinorUnits: order.totals ? order.totals.deliveryFeeMinorUnits : null,
        items: (order.items || []).map((item) => ({
          productName: item.productName,
          quantity: item.quantity,
          lineTotalMinorUnits: item.lineTotalMinorUnits,
        })),
        delivery: order.delivery ? { address: order.delivery.address } : null,
      },
    };
  }

  orderNotFound() {
    return new ApiError(404, ORDER_MESSAGES.ORDER_NOT_FOUND, ERROR_CODES.ORDER_NOT_FOUND);
  }

  invalidOrder(message) {
    return new ApiError(400, message, ERROR_CODES.INVALID_ORDER);
  }

  cartEmpty() {
    return new ApiError(400, ORDER_MESSAGES.CART_EMPTY, ERROR_CODES.CART_EMPTY);
  }

  cartNotFound() {
    return new ApiError(404, ORDER_MESSAGES.CART_EMPTY, ERROR_CODES.CART_NOT_FOUND);
  }

  invalidCartItem() {
    return new ApiError(
      404,
      'A cart item references an unavailable product',
      ERROR_CODES.INVALID_CART_ITEM
    );
  }

  idempotencyConflict() {
    return new ApiError(
      409,
      ORDER_MESSAGES.IDEMPOTENCY_CONFLICT,
      ERROR_CODES.ORDER_IDEMPOTENCY_CONFLICT
    );
  }

  orderNumberGenerationFailed() {
    return new ApiError(
      500,
      ORDER_MESSAGES.ORDER_NUMBER_GENERATION_FAILED,
      ERROR_CODES.ORDER_NUMBER_GENERATION_FAILED
    );
  }

  cancellationNotAllowed() {
    return new ApiError(
      409,
      ORDER_MESSAGES.CANCELLATION_NOT_ALLOWED,
      ERROR_CODES.ORDER_CANCELLATION_NOT_ALLOWED
    );
  }

  confirmationNotAllowed() {
    return new ApiError(
      409,
      ORDER_MESSAGES.CONFIRMATION_NOT_ALLOWED,
      ERROR_CODES.ORDER_CONFIRMATION_NOT_ALLOWED
    );
  }

  processingNotAllowed() {
    return new ApiError(
      409,
      ORDER_MESSAGES.PROCESSING_NOT_ALLOWED,
      ERROR_CODES.ORDER_PROCESSING_NOT_ALLOWED
    );
  }

  rejectionNotAllowed() {
    return new ApiError(
      409,
      ORDER_MESSAGES.REJECTION_NOT_ALLOWED,
      ERROR_CODES.ORDER_REJECTION_NOT_ALLOWED
    );
  }

  invalidState() {
    return new ApiError(409, ORDER_MESSAGES.INVALID_STATE, ERROR_CODES.ORDER_INVALID_STATE);
  }

  /**
   * Stable fingerprint of the normalized checkout request. Stored on the
   * order and compared on retries: same key + same body → return the original
   * order; same key + different body → ORDER_IDEMPOTENCY_CONFLICT. The
   * fingerprint covers the REQUEST, not server-derived values (totals/zone/fee
   * may legitimately change between retries if the catalog changed).
   */
  computeFingerprint({ delivery, notes, paymentMethod }) {
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          address: delivery.address,
          notes: notes === undefined || notes === null ? null : notes,
          paymentMethod,
        })
      )
      .digest('hex');
  }

  generateOrderNumber(date = new Date()) {
    const ymd = date.toISOString().slice(0, 10).replace(/-/g, '');
    const sequence = String(Math.floor(Math.random() * 1_000_000)).padStart(
      ORDER_LIMITS.ORDER_NUMBER_SEQUENCE_WIDTH,
      '0'
    );
    return `${ORDER_LIMITS.ORDER_NUMBER_PREFIX}${ymd}-${sequence}`;
  }

  isDuplicateKeyError(err) {
    return Boolean(
      err &&
        (err.code === 11000 ||
          (typeof err.name === 'string' && err.name.includes('MongoServerError'))) &&
        err.keyPattern
    );
  }

  isOrderNumberConflict(err) {
    return Boolean(
      err && err.keyPattern && Object.prototype.hasOwnProperty.call(err.keyPattern, 'orderNumber')
    );
  }

  isIdempotencyConflict(err) {
    return Boolean(
      err &&
        err.keyPattern &&
        Object.prototype.hasOwnProperty.call(err.keyPattern, 'idempotencyKey')
    );
  }

  async assertCartLine(productVariantId, quantity, session) {
    const variant = await this.variantRepository.findById(productVariantId, { session });
    if (!variant || !variant.isActive) {
      throw this.invalidCartItem();
    }
    const product = await this.productRepository.findById(String(variant.productId), { session });
    if (!product || !product.isActive) {
      throw this.invalidCartItem();
    }
    return { product, variant };
  }

  /**
   * CHECKOUT: creates an order from the customer's cart in ONE transaction.
   */
  async checkout({ customerId, delivery, notes, paymentMethod, idempotencyKey }) {
    assertObjectId(customerId, 'customerId');
    if (!idempotencyKey) {
      throw this.invalidOrder('Idempotency-Key is required');
    }
    const fingerprint = this.computeFingerprint({ delivery, notes, paymentMethod });

    const outcome = await this.runTransaction(async (session) => {
      const existing = await this.orderRepository.findByIdempotencyKey(
        customerId,
        idempotencyKey,
        { session }
      );
      if (existing) {
        if (existing.idempotencyFingerprint !== fingerprint) {
          throw this.idempotencyConflict();
        }
        return { order: existing, isRetry: true };
      }

      const cart = await this.cartRepository.findByCustomer(customerId, { session });
      if (!cart) {
        throw this.cartNotFound();
      }
      if (cart.isCheckedOut || !cart.items || cart.items.length === 0) {
        throw this.cartEmpty();
      }

      const lines = [];
      for (const item of cart.items) {
        const { product, variant } = await this.assertCartLine(
          String(item.productVariantId),
          item.quantity,
          session
        );
        lines.push(
          this.buildOrderItem(product, variant, item.quantity)
        );
      }

      const zone = classifyDeliveryZone(delivery.address);
      const deliveryFee = DELIVERY_FEES_MINOR_UNITS[zone];
      const totals = this.computeTotals(lines, deliveryFee);

      const order = await this.createOrderWithRetry({
        customerId,
        fingerprint,
        idempotencyKey,
        delivery,
        notes,
        paymentMethod,
        zone,
        deliveryFee,
        totals,
        lines,
        session,
      });

      const reservationIds = [];
      for (const line of lines) {
        const reservation = await this.reservationService.createReservationInTransaction({
          productVariantId: String(line.productVariantId),
          quantity: line.quantity,
          referenceType: 'ORDER',
          referenceId: String(order._id),
          metadata: { orderId: String(order._id) },
          performedBy: customerId,
          session,
        });
        reservationIds.push(reservation._id);
      }

      const updated = await this.orderRepository.updateById(
        String(order._id),
        {
          $set: {
            reservationReference: { reservationIds, referenceType: 'ORDER' },
          },
        },
        { session }
      );

      await this.cartRepository.markCheckedOutAndClear(customerId, { session });

      return { order: updated || order, isRetry: false };
    });

    if (!outcome.isRetry) {
      await this.maybeNotify({
        userId: customerId,
        eventType: NOTIFICATION_EVENT_TYPES.ORDER_PLACED,
        data: this.buildOrderNotificationData(outcome.order),
      });
    }

    return {
      order: serializeCustomerOrder(outcome.order),
      isRetry: outcome.isRetry,
    };
  }

  buildOrderItem(product, variant, quantity) {
    const basePrice = this.variantBasePrice(variant, product);
    const unitPrice = this.effectiveSellingPrice(basePrice, product.discount);
    const discountPerUnit = Math.max(0, basePrice - unitPrice);
    return {
      productId: product._id,
      productVariantId: variant._id,
      productName: product.name,
      variantAttributes: variant.attributes || {},
      sku: variant.sku,
      quantity,
      unitPriceMinorUnits: unitPrice,
      discountMinorUnits: discountPerUnit,
      lineTotalMinorUnits: unitPrice * quantity,
    };
  }

  /**
   * Effective unit price (percentage/fixed discount) — delegated to the
   * product serializer so Phase 05 pricing rules stay centralized.
   */
  effectiveSellingPrice(basePrice, discount) {
    // Lazy require to keep this module free of a top-level product import
    // (both stay dependency-light and testable with stubs).
    const { computeEffectiveSellingPrice } = require('../products/product.serializer');
    return computeEffectiveSellingPrice(basePrice, discount);
  }

  variantBasePrice(variant, product) {
    if (typeof variant.sellingPriceOverride === 'number') {
      return variant.sellingPriceOverride;
    }
    return product.sellingPrice;
  }

  computeTotals(lines, deliveryFee) {
    const itemsSubtotal = lines.reduce((sum, line) => sum + line.lineTotalMinorUnits, 0);
    const totalDiscount = lines.reduce(
      (sum, line) => sum + line.discountMinorUnits * line.quantity,
      0
    );
    return {
      itemsSubtotalMinorUnits: itemsSubtotal,
      totalDiscountMinorUnits: totalDiscount,
      deliveryFeeMinorUnits: deliveryFee,
      grandTotalMinorUnits: itemsSubtotal - totalDiscount + deliveryFee,
    };
  }

  async createOrderWithRetry({
    customerId,
    fingerprint,
    idempotencyKey,
    delivery,
    notes,
    paymentMethod,
    zone,
    deliveryFee,
    totals,
    lines,
    session,
  }) {
    for (let attempt = 0; attempt <= ORDER_LIMITS.ORDER_NUMBER_RETRIES; attempt += 1) {
      try {
        return await this.orderRepository.create(
          {
            customerId,
            orderNumber: this.generateOrderNumber(),
            idempotencyKey,
            idempotencyFingerprint: fingerprint,
            status: ORDER_STATUSES.PENDING,
            statusHistory: [
              { status: ORDER_STATUSES.PENDING, at: new Date(), by: customerId, note: null },
            ],
            delivery: {
              address: delivery.address,
              zone,
              deliveryFeeMinorUnits: deliveryFee,
            },
            totals,
            items: lines,
            reservationReference: null,
            paymentMethod,
            notes: notes === undefined || notes === null ? null : notes,
          },
          { session }
        );
      } catch (err) {
        if (this.isDuplicateKeyError(err) && this.isOrderNumberConflict(err)) {
          continue;
        }
        if (this.isDuplicateKeyError(err) && this.isIdempotencyConflict(err)) {
          const existing = await this.orderRepository.findByIdempotencyKey(
            customerId,
            idempotencyKey,
            { session }
          );
          if (existing) {
            if (existing.idempotencyFingerprint !== fingerprint) {
              throw this.idempotencyConflict();
            }
            return existing;
          }
          throw err;
        }
        throw err;
      }
    }
    throw this.orderNumberGenerationFailed();
  }

  async releaseOrderReservations(order, performedBy, session) {
    const ref = order.reservationReference;
    if (!ref || !ref.reservationIds || ref.reservationIds.length === 0) {
      return;
    }
    await this.reservationService.releaseReservationsInTransaction({
      reservationIds: ref.reservationIds,
      performedBy,
      session,
    });
  }

  /**
   * Shared atomic status transition used by cancel (customer) and the admin
   * order service. The transition is a conditional update guarded on
   * `fromStatus`; a lost race re-reads nothing and surfaces `notAllowedError`
   * (the caller supplies the exact code for its action).
   * Terminal transitions (CANCELLED/REJECTED) release the order's ACTIVE
   * reservations in the SAME transaction.
   */
  async performTransition({ orderId, fromStatus, toStatus, performedBy, note, notAllowedError }) {
    assertObjectId(orderId, 'orderId');
    assertObjectId(performedBy, 'performedBy');

    const existing = await this.orderRepository.findById(orderId);
    if (!existing) {
      throw this.orderNotFound();
    }
    if (existing.status !== fromStatus) {
      throw notAllowedError;
    }

    const historyEntry = { status: toStatus, at: new Date(), by: performedBy, note: note || null };

    return this.runTransaction(async (session) => {
      const updated = await this.orderRepository.transitionStatus(
        orderId,
        fromStatus,
        toStatus,
        historyEntry,
        { session }
      );
      if (!updated) {
        throw notAllowedError;
      }
      if (toStatus === ORDER_STATUSES.CANCELLED || toStatus === ORDER_STATUSES.REJECTED) {
        await this.releaseOrderReservations(updated, performedBy, session);
      }
      return updated;
    });
  }

  /**
   * CANCEL (customer, own order). Only PENDING/CONFIRMED may be cancelled.
   * Releasing reservations happens inside performTransition.
   */
  async cancelCustomerOrder({ customerId, orderId, performedBy }) {
    assertObjectId(customerId, 'customerId');
    assertObjectId(orderId, 'orderId');

    const order = await this.orderRepository.findOne({ _id: orderId, customerId });
    if (!order) {
      throw this.orderNotFound();
    }
    if (
      order.status !== ORDER_STATUSES.PENDING &&
      order.status !== ORDER_STATUSES.CONFIRMED
    ) {
      throw this.cancellationNotAllowed();
    }

    const updated = await this.performTransition({
      orderId,
      fromStatus: order.status,
      toStatus: ORDER_STATUSES.CANCELLED,
      performedBy,
      note: null,
      notAllowedError: this.cancellationNotAllowed(),
    });

    await this.maybeCancelCourierShipment({ orderId, performedBy });
    await this.maybeNotify({
      userId: customerId,
      eventType: NOTIFICATION_EVENT_TYPES.ORDER_CANCELLED,
      data: this.buildOrderNotificationData(updated),
    });
    return serializeCustomerOrder(updated);
  }

  /**
   * HISTORY (customer, own orders). Newest first.
   */
  async listCustomerOrders({ customerId, page, limit }) {
    assertObjectId(customerId, 'customerId');
    const { page: safePage, limit: safeLimit, skip } = normalizePagination({ page, limit });
    const filter = { customerId };
    const [docs, total] = await Promise.all([
      this.orderRepository.findMany(filter, {
        sort: { createdAt: -1 },
        skip,
        limit: safeLimit,
      }),
      this.orderRepository.count(filter),
    ]);
    return {
      orders: docs.map((doc) => serializeCustomerOrder(doc)),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  /**
   * DETAIL (customer, own order). A cross-customer read resolves as 404
   * ORDER_NOT_FOUND (the filter includes `customerId`).
   */
  async getCustomerOrder({ customerId, orderId }) {
    assertObjectId(customerId, 'customerId');
    assertObjectId(orderId, 'orderId');
    const doc = await this.orderRepository.findOne({ _id: orderId, customerId });
    if (!doc) {
      throw this.orderNotFound();
    }
    return serializeCustomerOrder(doc);
  }
}

module.exports = { OrderService };
