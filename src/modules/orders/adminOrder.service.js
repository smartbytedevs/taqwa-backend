'use strict';

const { assertObjectId } = require('./order.validation');
const { serializeAdminOrder } = require('./order.serializer');
const { normalizePagination } = require('../../utils/pagination');
const { canTransition } = require('./order.state-machine');
const { ORDER_STATUSES, REACHABLE_ORDER_STATUSES } = require('./order.constants');
const { NOTIFICATION_EVENT_TYPES } = require('../notifications/notification.constants');
const { createMaybeNotify } = require('../notifications/notification.service');

/**
 * Admin/Staff order business logic (Phase 07, ADR-0015).
 *
 * These operations are NOT customer-scoped (staff/admin can read any order).
 * The acting staff/admin id (`performedBy`) is always `req.user.id` — never a
 * body field. State transitions delegate to OrderService.performTransition,
 * which owns the atomic conditional status update and the reservation-release
 * side effect for terminal transitions.
 */
class AdminOrderService {
  constructor({
    orderRepository,
    orderService,
    courierService = null,
    notificationService = null,
    autoDispatchOnConfirm = false,
  }) {
    if (!orderRepository || typeof orderRepository.findMany !== 'function') {
      throw new Error('AdminOrderService requires an orderRepository');
    }
    if (!orderService || typeof orderService.performTransition !== 'function') {
      throw new Error('AdminOrderService requires an orderService');
    }
    this.orderRepository = orderRepository;
    this.orderService = orderService;
    this.courierService = courierService;
    this.notificationService = notificationService;
    this.maybeNotify = createMaybeNotify(notificationService);
    this.autoDispatchOnConfirm = Boolean(autoDispatchOnConfirm);
  }

  /**
   * Best-effort courier dispatch after confirmation. Enabled ONLY by
   * COURIER_AUTO_DISPATCH_ON_CONFIRM=true. Provider failures must never roll
   * back the confirmation — the shipment stays retryable via
   * POST /admin/shipments/:id/retry.
   */
  async maybeAutoDispatch({ orderId, performedBy }) {
    if (!this.autoDispatchOnConfirm || !this.courierService) {
      return;
    }
    try {
      await this.courierService.dispatchForOrder({
        orderId,
        performedBy,
        note: 'Auto-dispatch after confirmation',
      });
    } catch (err) {
      console.error('[courier] auto-dispatch failed', { orderId, error: err.message });
    }
  }

  async listOrders({ status, customerId, page, limit }) {
    const filter = {};
    if (status !== undefined && status !== null && status !== '') {
      if (!REACHABLE_ORDER_STATUSES.includes(status)) {
        throw this.orderService.invalidOrder(
          `status must be one of: ${REACHABLE_ORDER_STATUSES.join(', ')}`
        );
      }
      filter.status = status;
    }
    if (customerId !== undefined && customerId !== null && customerId !== '') {
      assertObjectId(customerId, 'customerId');
      filter.customerId = customerId;
    }
    const { page: safePage, limit: safeLimit, skip } = normalizePagination({ page, limit });
    return this.list(filter, safePage, safeLimit, skip);
  }

  async list(filter, safePage, safeLimit, skip) {
    const [docs, total] = await Promise.all([
      this.orderRepository.findMany(filter, {
        sort: { createdAt: -1 },
        skip,
        limit: safeLimit,
      }),
      this.orderRepository.count(filter),
    ]);
    return {
      orders: docs.map((doc) => serializeAdminOrder(doc)),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  async getOrder(orderId) {
    assertObjectId(orderId, 'orderId');
    const doc = await this.orderRepository.findById(orderId);
    if (!doc) {
      throw this.orderService.orderNotFound();
    }
    return serializeAdminOrder(doc);
  }

  async assertTransition(orderId, fromStatus, toStatus, notAllowedError) {
    const doc = await this.orderRepository.findById(orderId);
    if (!doc) {
      throw this.orderService.orderNotFound();
    }
    if (!canTransition(doc.status, toStatus)) {
      throw notAllowedError;
    }
    return doc;
  }

  async confirmOrder({ orderId, performedBy, note }) {
    const doc = await this.assertTransition(
      orderId,
      ORDER_STATUSES.PENDING,
      ORDER_STATUSES.CONFIRMED,
      this.orderService.confirmationNotAllowed()
    );
    const updated = await this.orderService.performTransition({
      orderId,
      fromStatus: doc.status,
      toStatus: ORDER_STATUSES.CONFIRMED,
      performedBy,
      note,
      notAllowedError: this.orderService.confirmationNotAllowed(),
    });
    await this.maybeAutoDispatch({ orderId, performedBy });
    await this.maybeNotify({
      userId: String(updated.customerId),
      eventType: NOTIFICATION_EVENT_TYPES.ORDER_CONFIRMED,
      data: this.orderService.buildOrderNotificationData(updated),
    });
    return serializeAdminOrder(updated);
  }

  async processOrder({ orderId, performedBy, note }) {
    const doc = await this.assertTransition(
      orderId,
      ORDER_STATUSES.CONFIRMED,
      ORDER_STATUSES.PROCESSING,
      this.orderService.processingNotAllowed()
    );
    const updated = await this.orderService.performTransition({
      orderId,
      fromStatus: doc.status,
      toStatus: ORDER_STATUSES.PROCESSING,
      performedBy,
      note,
      notAllowedError: this.orderService.processingNotAllowed(),
    });
    await this.maybeNotify({
      userId: String(updated.customerId),
      eventType: NOTIFICATION_EVENT_TYPES.ORDER_PROCESSING,
      data: this.orderService.buildOrderNotificationData(updated),
    });
    return serializeAdminOrder(updated);
  }

  async rejectOrder({ orderId, performedBy, note }) {
    const doc = await this.assertTransition(
      orderId,
      ORDER_STATUSES.PENDING,
      ORDER_STATUSES.REJECTED,
      this.orderService.rejectionNotAllowed()
    );
    const updated = await this.orderService.performTransition({
      orderId,
      fromStatus: doc.status,
      toStatus: ORDER_STATUSES.REJECTED,
      performedBy,
      note,
      notAllowedError: this.orderService.rejectionNotAllowed(),
    });
    await this.maybeNotify({
      userId: String(updated.customerId),
      eventType: NOTIFICATION_EVENT_TYPES.ORDER_REJECTED,
      data: this.orderService.buildOrderNotificationData(updated),
    });
    return serializeAdminOrder(updated);
  }
}

module.exports = { AdminOrderService };
