import { useState, useEffect, useCallback, useMemo } from 'react';

interface StockItem {
  id: string;
  productId: string;
  locationId: string;
  quantity: number;
  inStock: boolean;
  lastMovementAt: string | null;
  threshold: number;
}

interface ProductInfo {
  id: string;
  name: string;
  category: string | null;
}

const CATEGORIES = [
  'All',
  'Food & Groceries',
  'Beverages',
  'Bath & Personal Care',
  'Cleaning',
  'Paper Products',
  'Home Maintenance',
  'Fitness & Nutrition',
  'Automotive',
  'Miscellaneous',
] as const;

// Map legacy categories to approved categories
const CATEGORY_MAP: Record<string, string> = {
  HVAC: 'Home Maintenance',
  Paper: 'Paper Products',
};

function getMappedCategory(raw: string | null): string {
  if (!raw) return 'Uncategorized';
  return CATEGORY_MAP[raw] ?? raw;
}

function InventoryPage() {
  const [items, setItems] = useState<{ stock: StockItem; product: ProductInfo }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<string>('All');

  const fetchInventory = useCallback(async () => {
    try {
      setLoading(true);
      const stockRes = await fetch('/api/stock');
      const productsRes = await fetch('/api/products');
      if (!stockRes.ok) throw new Error(`Stock API returned ${stockRes.status}`);
      if (!productsRes.ok) throw new Error(`Products API returned ${productsRes.status}`);
      const stockBody = await stockRes.json() as { stockBalances?: StockItem[] };
      const productsBody = await productsRes.json() as { products?: ProductInfo[] };
      const stockData: StockItem[] = stockBody.stockBalances || [];
      const productData: ProductInfo[] = productsBody.products || [];
      const mapped = stockData.map((s: StockItem) => {
        const product = productData.find((p: ProductInfo) => p.id === s.productId);
        return { stock: s, product: product || { id: s.productId, name: 'Unknown', category: null } };
      });
      setItems(mapped);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory');
      setItems([]);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchInventory(); }, [fetchInventory]);

  const filteredItems = useMemo(() => {
    if (category === 'All') return items;
    return items.filter(({ product }) => getMappedCategory(product.category) === category);
  }, [items, category]);

  if (loading) {
    return (
      <div className="page">
        <h1 className="page-title">Inventory</h1>
        <div className="skeleton-card" />
        <div className="skeleton-card" />
        <div className="skeleton-card" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="page">
        <h1 className="page-title">Inventory</h1>
        <div className="error-state">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <p>{error}</p>
          <button className="btn btn-sm" onClick={fetchInventory}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <h1 className="page-title">Inventory</h1>
      <div className="category-filter">
        {CATEGORIES.map(cat => (
          <button
            key={cat}
            className={`category-pill ${category === cat ? 'active' : ''}`}
            onClick={() => setCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>
      {filteredItems.length === 0 && category === 'All' ? (
        <div className="empty-state">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="empty-icon">
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
            <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
            <line x1="12" y1="22.08" x2="12" y2="12" />
          </svg>
          <p>No inventory items yet.</p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="empty-state">
          <p>No items in this category.</p>
        </div>
      ) : (
        <div className="inventory-list">
          {filteredItems.map(({ stock, product }) => (
            <div key={stock.id} className="stock-card">
              <div className="stock-card-main">
                <div className="stock-info">
                  <h3 className="stock-name">{product.name}</h3>
                  <span className="stock-category">{getMappedCategory(product.category)}</span>
                </div>
                <div className="stock-quantity">
                  <span className={`quantity-value ${stock.inStock ? '' : 'low'}`}>
                    {stock.quantity}
                  </span>
                  <span className="quantity-label">in stock</span>
                </div>
              </div>
              {stock.lastMovementAt && (
                <div className="stock-meta">Updated {new Date(stock.lastMovementAt).toLocaleDateString()}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default InventoryPage;
