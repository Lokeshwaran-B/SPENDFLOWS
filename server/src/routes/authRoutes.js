import express from 'express';
import { getDbStatus, isMongoConnectionError } from '../config/db.js';
import { createRequireDatabase } from '../middleware/dbReady.js';
import { User } from '../models/User.js';
import {
  hashPassword,
  isValidEmail,
  normalizeEmail,
  signAuthToken,
  toSafeUser,
  verifyPassword
} from '../utils/auth.js';

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

/**
 * Creates authentication routes for employee registration/login and admin login.
 * @param {{ jwtSecret: string, jwtExpiresIn?: string, UserModel?: typeof User, requireAuth: express.RequestHandler, getDbStatusFn?: () => object }} options
 */
export function createAuthRouter({
  jwtSecret,
  jwtExpiresIn = '7d',
  UserModel = User,
  requireAuth,
  getDbStatusFn = getDbStatus
}) {
  const router = express.Router();
  const requireDatabase = createRequireDatabase({
    getConnection: () => UserModel.db,
    getDbStatusFn
  });

  async function handleRoleLogin(req, res, expectedRole, wrongRoleMessage) {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !isValidEmail(email) || !password) {
      return res.status(400).json({
        ok: false,
        errorCode: 'INVALID_INPUT',
        error: 'Valid email and password are required'
      });
    }

    let user;
    try {
      user = await UserModel.findOne({ email });
    } catch (err) {
      if (isMongoConnectionError(err, UserModel.db)) {
        return res.status(503).json({
          ok: false,
          errorCode: 'DATABASE_UNAVAILABLE',
          error: 'Database is unavailable. Check the MongoDB connection and try again.'
        });
      }
      throw err;
    }

    const isPasswordValid = await verifyPassword(password, user?.passwordHash);

    if (!user || !isPasswordValid) {
      return res.status(401).json({
        ok: false,
        errorCode: 'INVALID_CREDENTIALS',
        error: 'Invalid email or password'
      });
    }

    if (user.isActive === false) {
      return res.status(403).json({
        ok: false,
        errorCode: 'ACCOUNT_DEACTIVATED',
        error: 'Account is deactivated'
      });
    }

    if (user.role !== expectedRole) {
      return res.status(403).json({
        ok: false,
        errorCode: 'FORBIDDEN_ROLE',
        error: wrongRoleMessage
      });
    }

    const token = signAuthToken(user, jwtSecret, jwtExpiresIn);
    return res.status(200).json({
      ok: true,
      token,
      user: toSafeUser(user)
    });
  }

  router.post('/employee/register', requireDatabase, async (req, res, next) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const email = normalizeEmail(req.body?.email);
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const department =
        typeof req.body?.department === 'string' && req.body.department.trim()
          ? req.body.department.trim()
          : 'General';

      if (req.body?.role && req.body.role !== 'employee') {
        return res.status(403).json({
          ok: false,
          errorCode: 'FORBIDDEN_ROLE',
          error: 'Employee registration cannot assign admin privileges'
        });
      }

      if (name.length < 2 || name.length > 100) {
        return res.status(400).json({
          ok: false,
          errorCode: 'INVALID_INPUT',
          error: 'Name must be between 2 and 100 characters'
        });
      }

      if (!isValidEmail(email)) {
        return res.status(400).json({
          ok: false,
          errorCode: 'INVALID_INPUT',
          error: 'A valid email address is required'
        });
      }

      if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({
          ok: false,
          errorCode: 'INVALID_INPUT',
          error: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`
        });
      }

      const existing = await UserModel.findOne({ email });
      if (existing) {
        return res.status(409).json({
          ok: false,
          errorCode: 'DUPLICATE_EMAIL',
          error: 'An account with this email already exists'
        });
      }

      const passwordHash = await hashPassword(password);
      const user = await UserModel.create({
        name,
        email,
        passwordHash,
        role: 'employee',
        department,
        isActive: true
      });

      const token = signAuthToken(user, jwtSecret, jwtExpiresIn);
      return res.status(201).json({
        ok: true,
        token,
        user: toSafeUser(user)
      });
    } catch (err) {
      if (err?.code === 11000) {
        return res.status(409).json({
          ok: false,
          errorCode: 'DUPLICATE_EMAIL',
          error: 'An account with this email already exists'
        });
      }
      return next(err);
    }
  });

  router.post('/employee/login', requireDatabase, async (req, res, next) => {
    try {
      return await handleRoleLogin(
        req,
        res,
        'employee',
        'Access denied: please use the Admin login portal'
      );
    } catch (err) {
      return next(err);
    }
  });

  router.post('/admin/login', requireDatabase, async (req, res, next) => {
    try {
      return await handleRoleLogin(
        req,
        res,
        'admin',
        'Access denied: admin privileges required'
      );
    } catch (err) {
      return next(err);
    }
  });

  router.get('/me', requireDatabase, requireAuth, (req, res) => {
    res.status(200).json({
      ok: true,
      user: req.user
    });
  });

  return router;
}
