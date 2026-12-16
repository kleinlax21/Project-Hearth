import InventoryList from '../components/InventoryList.tsx';

function TodayPage() {
  return (
    <div className="page">
      <h1 className="page-title">Today</h1>
      <div className="section">
        <h2 className="section-title">Inventory</h2>
        <InventoryList />
      </div>
    </div>
  );
}

export default TodayPage;
