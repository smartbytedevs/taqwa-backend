'use strict';

const ApiError = require('../../utils/ApiError');
const { USER_MESSAGES, DEFAULT_USER_ROLE, DEFAULT_USER_STATUS } = require('./user.constants');

/**
 * Application-level user logic.
 *
 * Owns business rules: identity resolution, customer provisioning, and the
 * safe API representation of a user. It NEVER handles credentials — the
 * backend stores no passwords, sessions, or authentication secrets.
 */
class UserService {
  constructor({ repository, autoProvisionCustomers = true }) {
    this.repository = repository;
    this.autoProvisionCustomers = autoProvisionCustomers;
  }

  async findById(id) {
    const user = await this.repository.findById(id);
    return user ? this.toApplicationIdentity(user) : null;
  }

  /**
   * Resolves the application user for a verified authentication identity.
   *
   *   JWT → req.auth → find by authProviderId
   *     · existing user  → return its application identity
   *     · missing user   → provision a CUSTOMER if auto-provisioning is
   *       allowed; otherwise a controlled application-level error.
   *
   * Auto-provisioning NEVER creates ADMIN/STAFF accounts from JWT claims.
   */
  async resolveAuthenticatedUser(authIdentity) {
    const user = await this.repository.findByAuthProviderId(
      authIdentity.authProviderId
    );
    if (user) {
      return this.toApplicationIdentity(user);
    }

    if (this.autoProvisionCustomers) {
      const created = await this.provisionCustomer(authIdentity);
      return this.toApplicationIdentity(created);
    }

    throw ApiError.forbidden(USER_MESSAGES.ACCOUNT_NOT_FOUND);
  }

  /**
   * Provisions a CUSTOMER application user for a new authentication identity.
   * Role and status are always CUSTOMER/ACTIVE — never taken from the JWT.
   */
  async provisionCustomer(authIdentity) {
    const data = {
      authProviderId: authIdentity.authProviderId,
      role: DEFAULT_USER_ROLE,
      status: DEFAULT_USER_STATUS,
    };
    if (typeof authIdentity.email === 'string' && authIdentity.email.length > 0) {
      data.email = authIdentity.email;
    }
    if (
      typeof authIdentity.displayName === 'string' &&
      authIdentity.displayName.length > 0
    ) {
      data.displayName = authIdentity.displayName;
    }
    return this.repository.create(data);
  }

  /**
   * Internal application identity placed on `req.user`. Includes the internal
   * `authProviderId` (used by services/audit) but never reaches API responses.
   */
  toApplicationIdentity(user) {
    return {
      id: String(user._id || user.id),
      authProviderId: user.authProviderId,
      email: user.email,
      displayName: user.displayName,
      phone: user.phone,
      role: user.role,
      status: user.status,
    };
  }

  /**
   * Safe API representation. Deliberately omits `authProviderId` and any
   * internal fields so future schema additions cannot leak to clients.
   */
  toSafeUser(user) {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      phone: user.phone,
      role: user.role,
      status: user.status,
    };
  }
}

module.exports = { UserService };
