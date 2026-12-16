import { z } from 'zod';

export const HouseholdCreateSchema = z.object({
  name: z.string().min(1).max(100),
  timezone: z.string().default('America/Chicago'),
});

export const ProductCreateSchema = z.object({
  name: z.string().min(1).max(200),
  category: z.string().max(100).nullable().optional(),
  barcode: z.string().max(50).nullable().optional(),
});

export const LocationCreateSchema = z.object({
  name: z.string().min(1).max(100),
  parentId: z.string().uuid().nullable().optional(),
});

export const StockBalanceSchema = z.object({
  id: z.string().uuid(),
  productId: z.string().uuid(),
  locationId: z.string().uuid(),
  quantity: z.number().int().min(0),
  inStock: z.boolean(),
  lastMovementAt: z.string().nullable(),
  threshold: z.number().int().min(0),
});

export const StockMovementSchema = z.object({
  id: z.string().uuid(),
  householdId: z.string().uuid(),
  productId: z.string().uuid(),
  locationId: z.string().uuid().nullable(),
  quantity: z.number().int(),
  type: z.enum(['purchase', 'consume', 'adjust_in', 'adjust_out', 'return', 'waste']),
  reason: z.string().nullable(),
  operationId: z.string().uuid(),
  occurredAt: z.string(),
  recordedAt: z.string(),
  createdAt: z.string(),
});

export const ShoppingLineSchema = z.object({
  id: z.string().uuid(),
  householdId: z.string().uuid(),
  productId: z.string().uuid().nullable(),
  name: z.string(),
  quantity: z.number(),
  unit: z.string(),
  purchased: z.boolean(),
  purchasedAt: z.string().nullable(),
  received: z.boolean(),
  receivedAt: z.string().nullable(),
  sourceTaskOccurrenceId: z.string().uuid().nullable(),
  createdAt: z.string(),
});
