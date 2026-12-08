import { PrismaClient } from '@prisma/client';
import { config } from '@/config';

/**
 * One client per process.
 *
 * Prisma manages its own connection pool, so a second instance means a second
 * pool — which under `tsx watch` accumulates on every reload until Postgres
 * refuses connections. Caching on `globalThis` survives hot reloads in
 * development; production gets a plain singleton.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: config.isProduction ? ['error'] : ['warn', 'error'],
  });

if (!config.isProduction) globalForPrisma.prisma = prisma;
