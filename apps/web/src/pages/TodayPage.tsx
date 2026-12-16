import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';

interface MetricData {
  percentage: number | null;
  numerator: number;
  denominator: number;
}

interface TodayDue {
  id: string;
  taskId: string;
  dueDate: string;
  completedAt: string | null;
}

interface TodayOverview {
  todayDue: TodayDue[];
  overdue: TodayDue[];
  inventoryHealth: MetricData;
  maintenanceHealth: MetricData;
}

interface TaskInfo {
  id: string;
  name: string;
  frequency: string;
  intervalDays: number;
}

function TodayPage() {
  const [overview, setOverview] = useState<TodayOverview | null>(null);
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const [todayRes, tasksRes] = await Promise.all([
        fetch('/api/today'),
        fetch('/api/tasks'),
      ]);
      if (!todayRes.ok || !tasksRes.ok) throw new Error(`API returned ${todayRes.status}`);
      const todayData = await todayRes.json() as TodayOverview;
      const tasksData = await tasksRes.json() as { tasks: TaskInfo[] };
      setOverview(todayData);
      setTasks(tasksData.tasks);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data');
      setOverview(null);
      setTasks([]);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);
  const taskMap = new Map(tasks.map(t => [t.id, t]));

  if (loading) {
    return (
      <div className="page">
        <h1 className="page-title">Today</h1>
        <div className="skeleton-card" />
        <div className="skeleton-card" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="page">
        <h1 className="page-title">Today</h1>
        <div className="error-state">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <p>{error}</p>
          <button className="btn btn-sm" onClick={fetchData}>Retry</button>
        </div>
      </div>
    );
  }

  if (!overview) return null;

  const todayDueCount = overview.todayDue.length;
  const overdueCount = overview.overdue.length;
  const invPct = overview.inventoryHealth.percentage !== null
    ? `${overview.inventoryHealth.numerator}/${overview.inventoryHealth.denominator}`
    : '—';
  const maintPct = overview.maintenanceHealth.percentage !== null
    ? `${overview.maintenanceHealth.numerator}/${overview.maintenanceHealth.denominator}`
    : '—';

  return (
    <div className="page">
      <h1 className="page-title">Today</h1>
      <div className="section">
        <h2 className="section-title">Overview</h2>
        <div style={{ display: 'flex', gap: 'var(--space-md)', flexWrap: 'wrap' }}>
          <div className="metric-card">
            <div className="metric-label">Inventory Health</div>
            <div className="metric-value">{invPct}</div>
            <div className="metric-detail">Balances above threshold</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Maintenance Health</div>
            <div className="metric-value">{maintPct}</div>
            <div className="metric-detail">Tasks without overdue</div>
          </div>
        </div>
      </div>
      {todayDueCount > 0 && (
        <div className="section">
          <h2 className="section-title">Due Today ({todayDueCount})</h2>
          {overview.todayDue.map(occ => {
            const task = taskMap.get(occ.taskId);
            return (
              <div key={occ.id} className="task-card">
                <div className="task-card-main">
                  <div className="task-info">
                    <div className="task-name">{task?.name || 'Unknown Task'}</div>
                    <div className="task-meta">Due today</div>
                  </div>
                  <Link to={`/tasks/${occ.taskId}`} className="btn btn-sm btn-outline">Complete</Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {overdueCount > 0 && (
        <div className="section">
          <h2 className="section-title">Overdue ({overdueCount})</h2>
          {overview.overdue.map(occ => {
            const task = taskMap.get(occ.taskId);
            return (
              <div key={occ.id} className="task-card task-card--overdue">
                <div className="task-card-main">
                  <div className="task-info">
                    <div className="task-name">{task?.name || 'Unknown Task'}</div>
                    <div className="task-meta" style={{ color: 'var(--color-warning)' }}>Overdue since {new Date(occ.dueDate).toLocaleDateString()}</div>
                  </div>
                  <Link to={`/tasks/${occ.taskId}`} className="btn btn-sm btn-outline">View</Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {todayDueCount === 0 && overdueCount === 0 && (
        <div className="empty-state">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="empty-icon">
            <path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
          </svg>
          <p>No tasks due today.</p>
        </div>
      )}
    </div>
  );
}

export default TodayPage;
