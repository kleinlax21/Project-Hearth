export type Household = {
  id: string;
  name: string;
  timezone: string;
  createdAt: string;
};

export type Location = {
  id: string;
  householdId: string;
  name: string;
  parentId: string | null;
  createdAt: string;
};

export type Product = {
  id: string;
  householdId: string;
  name: string;
  category: string | null;
  barcode: string | null;
  createdAt: string;
};

export type StockBalance = {
  id: string;
  productId: string;
  locationId: string;
  quantity: number;
  inStock: boolean;
  lastMovementAt: string | null;
  threshold: number;
};

export type StockMovementType =
  | 'purchase'
  | 'consume'
  | 'adjust_in'
  | 'adjust_out'
  | 'return'
  | 'waste';

export type StockMovement = {
  id: string;
  householdId: string;
  productId: string;
  locationId: string | null;
  quantity: number;
  type: StockMovementType;
  reason: string | null;
  operationId: string;
  occurredAt: string;
  recordedAt: string;
  createdAt: string;
};

export type RecurringTask = {
  id: string;
  householdId: string;
  name: string;
  frequency: string;
  intervalDays: number;
  startMode: string;
  startDate: string | null;
  supplyProductId: string | null;
  supplyLocationId: string | null;
  supplyQuantity: number;
  createdAt: string;
};

export type TaskOccurrence = {
  id: string;
  householdId: string;
  taskId: string;
  dueDate: string;
  completedAt: string | null;
  completedBy: string | null;
  operationId: string;
};

export type ShoppingLine = {
  id: string;
  householdId: string;
  productId: string | null;
  name: string;
  quantity: number;
  unit: string;
  purchased: boolean;
  purchasedAt: string | null;
  received: boolean;
  receivedAt: string | null;
  sourceTaskOccurrenceId: string | null;
  createdAt: string;
};

export type PurchaseReceipt = {
  id: string;
  householdId: string;
  shoppingLineId: string;
  quantityReceived: number;
  recordedAt: string;
};
