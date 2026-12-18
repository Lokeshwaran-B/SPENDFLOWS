import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { connectDB } from '../config/db.js';
import { User } from '../models/User.js';
import { hashPassword, isValidEmail, normalizeEmail } from '../utils/auth.js';

/**
 * Seeds or updates an admin account using environment variables only.
 * Never hardcodes passwords or creates employee accounts.
 */
export async function seedAdminFromEnv(sourceEnv = process.env, UserModel = User) {
  const email = normalizeEmail(sourceEnv.ADMIN_EMAIL);
  const password = typeof sourceEnv.ADMIN_PASSWORD === 'string' ? sourceEnv.ADMIN_PASSWORD : '';
  const name =
    typeof sourceEnv.ADMIN_NAME === 'string' && sourceEnv.ADMIN_NAME.trim()
      ? sourceEnv.ADMIN_NAME.trim()
      : 'SpendFlow Admin';
  const department =
    typeof sourceEnv.ADMIN_DEPARTMENT === 'string' && sourceEnv.ADMIN_DEPARTMENT.trim()
      ? sourceEnv.ADMIN_DEPARTMENT.trim()
      : 'Management';

  if (!email || !isValidEmail(email)) {
    throw new Error('ADMIN_EMAIL environment variable is required and must be a valid email');
  }
  if (!password || password.length < 8) {
    throw new Error('ADMIN_PASSWORD environment variable is required and must be at least 8 characters');
  }

  const passwordHash = await hashPassword(password);
  const existing = await UserModel.findOne({ email });

  if (existing) {
    existing.name = name;
    existing.passwordHash = passwordHash;
    existing.role = 'admin';
    existing.department = department;
    existing.isActive = true;
    await existing.save();
    return { action: 'updated', email };
  }

  await UserModel.create({
    name,
    email,
    passwordHash,
    role: 'admin',
    department,
    isActive: true
  });
  return { action: 'created', email };
}

async function runSeed() {
  try {
    await connectDB(env.mongodbUri);
    const result = await seedAdminFromEnv(process.env, User);
    console.log(`OK: Admin account ${result.action} (${result.email})`);
    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error(`ERROR: Admin seed failed — ${err.message}`);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isDirectExecution) {
  runSeed();
}
