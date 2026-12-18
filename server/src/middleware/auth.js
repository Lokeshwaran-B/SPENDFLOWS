import { isMongoConnectionError } from '../config/db.js';
import { User } from '../models/User.js';
import { toSafeUser, verifyAuthToken } from '../utils/auth.js';

/**
 * Builds authentication and role-based authorization middleware.
 * @param {{ jwtSecret: string, UserModel?: typeof User }} options
 */
export function createAuthMiddleware({ jwtSecret, UserModel = User }) {
  async function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        ok: false,
        errorCode: 'AUTH_REQUIRED',
        error: 'Authentication required'
      });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({
        ok: false,
        errorCode: 'AUTH_TOKEN_MISSING',
        error: 'Authentication token is missing'
      });
    }

    let payload;
    try {
      payload = verifyAuthToken(token, jwtSecret);
      if (!payload?.sub) {
        return res.status(401).json({
          ok: false,
          errorCode: 'AUTH_TOKEN_INVALID',
          error: 'Invalid authentication token'
        });
      }
    } catch (_err) {
      return res.status(401).json({
        ok: false,
        errorCode: 'AUTH_TOKEN_INVALID',
        error: 'Invalid or expired authentication token'
      });
    }

    if (UserModel.db && UserModel.db.readyState !== 1) {
      return res.status(503).json({
        ok: false,
        errorCode: UserModel.db.readyState === 2 ? 'DATABASE_RECONNECTING' : 'DATABASE_UNAVAILABLE',
        error: 'Database is unavailable. Check the MongoDB connection and try again.'
      });
    }

    try {
      const user = await UserModel.findById(payload.sub);
      if (!user) {
        return res.status(401).json({
          ok: false,
          errorCode: 'AUTH_USER_NOT_FOUND',
          error: 'Authenticated user no longer exists'
        });
      }

      if (user.isActive === false) {
        return res.status(403).json({
          ok: false,
          errorCode: 'ACCOUNT_DEACTIVATED',
          error: 'Account is deactivated'
        });
      }

      req.user = toSafeUser(user);
      return next();
    } catch (err) {
      if (isMongoConnectionError(err, UserModel.db)) {
        return res.status(503).json({
          ok: false,
          errorCode: 'DATABASE_UNAVAILABLE',
          error: 'Database is unavailable. Check the MongoDB connection and try again.'
        });
      }
      return next(err);
    }
  }

  function requireRole(...allowedRoles) {
    return (req, res, next) => {
      if (!req.user) {
        return res.status(401).json({
          ok: false,
          errorCode: 'AUTH_REQUIRED',
          error: 'Authentication required'
        });
      }
      if (!allowedRoles.includes(req.user.role)) {
        return res.status(403).json({
          ok: false,
          errorCode: 'FORBIDDEN_ROLE',
          error: 'Forbidden: insufficient permissions'
        });
      }
      return next();
    };
  }

  return { requireAuth, requireRole };
}
