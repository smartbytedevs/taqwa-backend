'use strict';

const ApiError = require('../../utils/ApiError');
const { ERROR_CODES } = require('../../constants');
const { PAYMENT_MESSAGES } = require('./payment.constants');
const { assertObjectId } = require('./paymentMethod.validation');
const {
  serializePaymentMethodForCustomer,
  serializePaymentMethodForAdmin,
} = require('./paymentMethod.serializer');

/**
 * PaymentMethod business logic (Phase 08, ADR-0016).
 *
 * ADMIN manages methods; customers only read ACTIVE ones. Deactivation is
 * ALWAYS soft (`isActive: false`) — payment methods are never hard deleted
 * because payments snapshot the method at submission time.
 */
class PaymentMethodService {
  constructor({ paymentMethodRepository }) {
    if (!paymentMethodRepository || typeof paymentMethodRepository.findById !== 'function') {
      throw new Error('PaymentMethodService requires a paymentMethodRepository');
    }
    this.paymentMethodRepository = paymentMethodRepository;
  }

  paymentMethodNotFound() {
    return new ApiError(
      404,
      PAYMENT_MESSAGES.PAYMENT_METHOD_NOT_FOUND,
      ERROR_CODES.PAYMENT_METHOD_NOT_FOUND
    );
  }

  codeAlreadyExists() {
    return new ApiError(
      409,
      `A payment method with this code already exists`,
      ERROR_CODES.PAYMENT_METHOD_CODE_ALREADY_EXISTS
    );
  }

  isDuplicateKeyError(err) {
    return Boolean(
      err &&
        err.code === 11000 &&
        err.keyPattern &&
        Object.prototype.hasOwnProperty.call(err.keyPattern, 'code')
    );
  }

  async listActiveForCustomer() {
    const docs = await this.paymentMethodRepository.findMany(
      { isActive: true },
      { sort: { sortOrder: 1 } }
    );
    return docs.map((doc) => serializePaymentMethodForCustomer(doc));
  }

  async createPaymentMethod(value) {
    try {
      const doc = await this.paymentMethodRepository.create(value);
      return serializePaymentMethodForAdmin(doc);
    } catch (err) {
      if (this.isDuplicateKeyError(err)) {
        throw this.codeAlreadyExists();
      }
      throw err;
    }
  }

  async updatePaymentMethod({ paymentMethodId, updates }) {
    assertObjectId(paymentMethodId, 'paymentMethodId');
    const existing = await this.paymentMethodRepository.findById(paymentMethodId);
    if (!existing) {
      throw this.paymentMethodNotFound();
    }
    const updated = await this.paymentMethodRepository.updateById(
      paymentMethodId,
      { $set: updates },
      { new: true, runValidators: true }
    );
    return serializePaymentMethodForAdmin(updated || existing);
  }

  async getPaymentMethodForAdmin(paymentMethodId) {
    assertObjectId(paymentMethodId, 'paymentMethodId');
    const doc = await this.paymentMethodRepository.findById(paymentMethodId);
    if (!doc) {
      throw this.paymentMethodNotFound();
    }
    return serializePaymentMethodForAdmin(doc);
  }
}

module.exports = { PaymentMethodService };
