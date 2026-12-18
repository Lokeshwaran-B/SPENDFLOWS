import mongoose from 'mongoose';
import { env } from '../config/env.js';
import {
  connectDB,
  getMongoServerErrors,
  getMongoUriDiagnostics,
  sanitizeMongoError
} from '../config/db.js';
import { User } from '../models/User.js';
import { Project } from '../models/Project.js';
import { Expense } from '../models/Expense.js';

async function verifyDatabase() {
  const diagnostics = getMongoUriDiagnostics(env.mongodbUri);
  console.log(
    `MongoDB URI diagnostics: exists=${diagnostics.exists}, hostname=${diagnostics.hostname || 'none'}, hasPlaceholder=${diagnostics.hasPlaceholder}`
  );

  try {
    const conn = await connectDB(env.mongodbUri);
    await conn.connection.db.admin().ping();
    console.log(`OK: Connected to MongoDB Atlas (${conn.connection.host}/${conn.connection.name})`);
    console.log(`Registered models: ${[User.modelName, Project.modelName, Expense.modelName].join(', ')}`);
    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error(`ERROR: MongoDB check failed — ${sanitizeMongoError(err)}`);
    for (const serverError of getMongoServerErrors(err)) {
      console.error(
        `MongoDB node error (${serverError.host}, ${serverError.code || serverError.name}): ${serverError.message}`
      );
    }
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  }
}

verifyDatabase();
