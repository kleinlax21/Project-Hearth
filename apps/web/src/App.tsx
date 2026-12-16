import { useState, useEffect, useCallback } from 'react';
import { Routes, Route, Link, useParams } from 'react-router-dom';
import InventoryPage from './pages/InventoryPage.tsx';
import TodayPage from './pages/TodayPage.tsx';
import './app.css';

function App() {
  return (
    <div className="app">
      <main className="main-content">
        <Routes>
          <Route path="/" element={<TodayPage />} />
          <Route path="/inventory" element={<InventoryPage />} />
          <Route path="/tasks" element={<TasksPage />} />
          <Route path="/tasks/:taskId" element={<TaskDetailPage />} />
          <Route path="/shopping" element={<ShoppingPage />} />
        </Routes>
      </main>
      <nav className="bottom-nav" aria-label="Main navigation">
        <Link to="/" className="nav-item">
          <span className="nav-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg></span><span>Today</span>
        </Link>
        <Link to="/inventory" className="nav-item">
          <span className="nav-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg></span><span>Inventory</span>
        </Link>
        <Link to="/tasks" className="nav-item">
          <span className="nav-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg></span><span>Tasks</span>
        </Link>
        <Link to="/shopping" className="nav-item">
          <span className="nav-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg></span><span>Shopping</span>
        </Link>
      </nav>
    </div>
  );
}
}

function ShoppingPage() {
  return (
    <div className="page">
      <h1 className="page-title">Shopping</h1>
      <div className="empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="empty-icon">
          <circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>
        </svg>
        <p>No shopping items yet.</p>
      </div>
    </div>
  );
}

function TasksPage() {
  const [tasks, setTasks] = useState<{ id: string; name: string; frequency: string; intervalDays: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetchTasks = useCallback(async () => {
    try { setLoading(true); const res = await fetch('/api/tasks'); if (!res.ok) throw new Error(`API ${res.status}`); const d = await res.json() as { tasks: { id: string; name: string; frequency: string; intervalDays: number }[] }; setTasks(d.tasks); setError(null); }
    catch (err) { setError(err instanceof Error ? err.message : 'Failed'); setTasks([]); } finally { setLoading(false); }
  }, []);
  useEffect(() => { fetchTasks(); }, [fetchTasks]);
  if (loading) return (<div className="page"><h1 className="page-title">Tasks</h1><div className="skeleton-card"/></div>);
  if (error) return (<div className="page"><h1 className="page-title">Tasks</h1><div className="error-state"><p>{error}</p><button className="btn btn-sm" onClick={fetchTasks}>Retry</button></div></div>);
  if (tasks.length === 0) return (<div className="page"><h1 className="page-title">Tasks</h1><div className="empty-state"><p>No tasks yet.</p></div></div>);
  return (
    <div className="page">
      <h1 className="page-title">Tasks</h1>
      <div className="inventory-list">
        {tasks.map(t => (
          <Link key={t.id} to={`/tasks/${t.id}`} className="task-card" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div className="task-card-main">
              <div className="task-info">
                <div className="task-name">{t.name}</div>
                <div className="task-meta">{t.frequency} · every {t.intervalDays} {t.intervalDays === 1 ? 'day' : 'days'}</div>
              </div>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: 'var(--color-text-tertiary)' }}><polyline points="9 18 15 12 9 6"/></svg>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
export default App;

function TaskDetailPage() {
  const { taskId } = useParams();
  const [task, setTask] = useState<{ id: string; name: string; frequency: string; intervalDays: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [result, setResult] = useState<{ balance?: { quantity: number }; nextDueDate?: string } | null>(null);
  const fetchTask = useCallback(async () => {
    if (!taskId) return;
    try { setLoading(true); const res = await fetch('/api/tasks'); if (!res.ok) throw new Error(`API ${res.status}`); const d = await res.json() as { tasks: { id: string; name: string; frequency: string; intervalDays: number }[] }; setTask(d.tasks.find(t => t.id === taskId) || null); setError(null); }
    catch (err) { setError(err instanceof Error ? err.message : 'Failed'); setTask(null); } finally { setLoading(false); }
  }, [taskId]);
  useEffect(() => { fetchTask(); }, [fetchTask]);
  const handleComplete = async () => {
    if (!taskId) return; setCompleting(true); setResult(null);
    try {
      const res = await fetch(`/api/tasks/${taskId}/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operationId: crypto.randomUUID() }) });
      if (res.ok) { const d = await res.json() as { balance?: { quantity: number }; nextDueDate?: string }; setResult(d); await fetchTask(); }
      else { const d = await res.json() as { error: string; message?: string }; setError(d.message || 'Failed'); }
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed'); } finally { setCompleting(false); }
  };
  if (loading) return (<div className="page"><h1 className="page-title">Task</h1><div className="skeleton-card"/></div>);
  if (error) return (<div className="page"><h1 className="page-title">Task</h1><div className="error-state"><p>{error}</p><button className="btn btn-sm" onClick={fetchTask}>Retry</button></div></div>);
  if (!task) return (<div className="page"><h1 className="page-title">Task</h1><div className="empty-state"><p>Task not found.</p></div></div>);
  return (
    <div className="page">
      <Link to="/tasks" className="section-link" style={{ display: 'inline-block', marginBottom: 'var(--space-md)' }}>← Back</Link>
      <h1 className="page-title">{task.name}</h1>
      <div className="section">
        <div className="metric-card">
          <div className="metric-label">Schedule</div>
          <div className="metric-value" style={{ fontSize: '1.1rem' }}>{task.frequency} · every {task.intervalDays} {task.intervalDays === 1 ? 'day' : 'days'}</div>
        </div>
      </div>
      {result?.balance !== undefined && (
        <div className="section">
          <div className="metric-card" style={{ borderColor: 'var(--color-success)' }}>
            <div className="metric-label" style={{ color: 'var(--color-success)' }}>Stock Updated</div>
            <div className="metric-value">{result.balance.quantity} remaining</div>
            {result.nextDueDate && <div className="metric-detail">Next due: {new Date(result.nextDueDate).toLocaleDateString()}</div>}
          </div>
        </div>
      )}
      <button className="btn btn-primary" onClick={handleComplete} disabled={completing} style={{ width: '100%', marginTop: 'var(--space-lg)' }}>{completing ? 'Completing...' : 'Complete'}</button>
    </div>
  );
}
