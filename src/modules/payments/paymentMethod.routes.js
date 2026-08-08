'use strict';

const { Router } = require('express');
const { ROLES } = require('../../constants');
const PaymentMethod = require('./paymentMethod.model');
const { createPaymentMethodRepository } = require('./paymentMethod.repository');
const { PaymentMethodService } = require('./paymentMethod.service');
const { createPaymentMethodController } = require('./paymentMethod.controller');
const authenticate = require('../../middlewares/authenticate');
const resolveCurrentUser = require('../../middlewares/resolveCurrentUser');
const authorizeRoles = require('../../middlewares/authorizeRoles');
const { defaultUserService } = require('../users/user.routes');

const defaultPaymentMethodService = new PaymentMethodService({
  paymentMethodRepository: createPaymentMethodRepository(PaymentMethod),
});

/**
 * Customer payment-method router, mounted at /api/v1/payment-methods.
 *
 * CUSTOMER-only; returns ACTIVE methods only (with their transfer
 * instructions). The raw metadata is intentional — customers need the account
 * details to make a manual transfer.
 */
function createPaymentMethodRouter({
  paymentMethodService = defaultPaymentMethodService,
  userService = defaultUserService,
  verifier,
} = {}) {
  const router = Router();
  const controller = createPaymentMethodController({ paymentMethodService });

  const customer = [
    authenticate(verifier),
    resolveCurrentUser({ userService }),
    authorizeRoles(ROLES.CUSTOMER),
  ];

  router.get('/', customer, controller.listPaymentMethods);

  return router;
}

const defaultRouter = createPaymentMethodRouter();

module.exports = { createPaymentMethodRouter, defaultRouter, defaultPaymentMethodService };
