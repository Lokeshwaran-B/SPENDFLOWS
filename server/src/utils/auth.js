import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { validateJwtSecret } from '../config/env.js';

const SALT_ROUNDS = 10;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function isValidEmail(email) {
  return EMAIL_REGEX.test(normalizeEmail(email));
}

export async function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(password, passwordHash) {
  if (!password || !passwordHash) {
    return false;
  }
  return bcrypt.compare(password, passwordHash);
}

export function signAuthToken(user, jwtSecret, expiresIn = '7d') {
  validateJwtSecret(jwtSecret);
  const userId = String(user._id || user.id);
  return jwt.sign(
    {
      sub: userId,
      role: user.role,
      email: user.email
    },
    jwtSecret,
    {
      algorithm: 'HS256',
      expiresIn
    }
  );
}

export function verifyAuthToken(token, jwtSecret) {
  validateJwtSecret(jwtSecret);
  return jwt.verify(token, jwtSecret, {
    algorithms: ['HS256']
  });
}

export function toSafeUser(user) {
  if (!user) {
    return null;
  }
  return {
    id: String(user._id || user.id),
    name: user.name,
    email: user.email,
    role: user.role,
    department: user.department || 'General',
    isActive: user.isActive !== false,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null
  };
}
