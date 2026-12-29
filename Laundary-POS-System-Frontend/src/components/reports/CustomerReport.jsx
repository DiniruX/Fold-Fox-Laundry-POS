import React, { useState, useEffect } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { CalendarIcon } from '@heroicons/react/24/outline';
import { getCustomerReport, exportCustomerReport } from '../../services/reportService';
import LoadingSpinner from '../ui/LoadingSpinner';
import ExportButtons from './ExportButtons';
import Button from '../ui/Button';
import toast from 'react-hot-toast';
import { formatOrderAmount } from '../../services/orderService';

const CustomerReport = () => {
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(null); // 'xlsx' | 'pdf' | null
  const [data, setData] = useState([]);
  const [summary, setSummary] = useState(null);
  const [filters, setFilters] = useState({
    startDate: '',
    endDate: '',
    limit: '10',
  });

  useEffect(() => {
    fetchReport();
  }, []);

  const fetchReport = async () => {
    try {
      setLoading(true);
      const params = { tz: new Date().getTimezoneOffset() };
      if (filters.startDate) params.startDate = filters.startDate;
      if (filters.endDate) params.endDate = filters.endDate;
      params.limit = filters.limit;

      const response = await getCustomerReport(params);
      setData(response.customerData || []);
      setSummary(response.summary || null);
    } catch (error) {
      toast.error('Failed to fetch customer report');
      console.error('Error fetching customer report:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleExport = async (format = 'xlsx') => {
    try {
      setExporting(format);
      const params = { tz: new Date().getTimezoneOffset() };
      if (filters.startDate) params.startDate = filters.startDate;
      if (filters.endDate) params.endDate = filters.endDate;
      params.limit = filters.limit;

      await exportCustomerReport(params, format);
      toast.success(`Report exported as ${format === 'pdf' ? 'PDF' : 'Excel'}`);
    } catch (error) {
      toast.error(error?.message || 'Failed to export report');
      console.error('Error exporting report:', error);
    } finally {
      setExporting(null);
    }
  };

  const chartData = data.slice(0, 10).map((item) => ({
    name: item.customerName?.substring(0, 15) || 'Unknown',
    spent: item.totalSpent,
    orders: item.totalOrders,
  }));

  // Totals across every customer in the period (the table lists only the top N)
  const totalCustomers = summary?.totalCustomers ?? data.length;
  const totalSpent = summary?.totalSpent ?? data.reduce((sum, item) => sum + (item.totalSpent || 0), 0);
  const totalOrders = summary?.totalOrders ?? data.reduce((sum, item) => sum + item.totalOrders, 0);

  const formatCurrency = (amount) => formatOrderAmount(amount ?? 0);

  return (
    <div className="space-y-6">
      {/* Enhanced Header with Filters */}
      <div className="bg-gradient-to-br from-purple-50 to-pink-50 rounded-xl shadow-sm p-6 border-l-4 border-purple-500">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="h-10 w-10 rounded-lg bg-purple-500 flex items-center justify-center shadow">
              <span className="text-white text-xl">👥</span>
            </div>
            <div>
              <h2 className="text-xl font-bold text-gray-900">Customer Analytics</h2>
              <p className="text-sm text-gray-600">Identify top customers and spending patterns</p>
            </div>
          </div>
          
          <div className="flex flex-col sm:flex-row gap-3">
            {/* Date Filters */}
            <div className="flex items-center gap-2 bg-white rounded-lg p-2 shadow-sm border border-gray-200">
              <CalendarIcon className="h-5 w-5 text-gray-400" />
              <input
                type="date"
                value={filters.startDate}
                onChange={(e) => setFilters({ ...filters, startDate: e.target.value })}
                className="border-0 px-2 py-1 text-sm focus:ring-2 focus:ring-orange-500 rounded"
              />
              <span className="text-gray-400">→</span>
              <input
                type="date"
                value={filters.endDate}
                min={filters.startDate || undefined}
                onChange={(e) => setFilters({ ...filters, endDate: e.target.value })}
                className="border-0 px-2 py-1 text-sm focus:ring-2 focus:ring-orange-500 rounded"
              />
            </div>

            {/* Limit */}
            <select
              value={filters.limit}
              onChange={(e) => setFilters({ ...filters, limit: e.target.value })}
              className="border border-gray-300 rounded-lg px-4 py-2 text-sm focus:ring-2 focus:ring-orange-500 focus:border-transparent bg-white shadow-sm"
            >
              <option value="10">🏆 Top 10</option>
              <option value="25">🏆 Top 25</option>
              <option value="50">🏆 Top 50</option>
              <option value="100">🏆 Top 100</option>
            </select>

            {/* Action Buttons */}
            <button
              onClick={fetchReport}
              disabled={loading}
              className="px-4 py-2 rounded-lg text-sm font-semibold text-white shadow-md hover:shadow-lg transition-all disabled:opacity-50"
              style={{ backgroundColor: '#fe7f2d' }}
            >
              {loading ? 'Loading...' : '🔄 Apply'}
            </button>
            <ExportButtons onExport={handleExport} exporting={exporting} disabled={data.length === 0} />
          </div>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Total Customers</p>
              <p className="text-2xl font-bold text-gray-900">{totalCustomers}</p>
            </div>
            <div className="h-12 w-12 bg-blue-100 rounded-full flex items-center justify-center">
              <span className="text-blue-600 text-xl">👥</span>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Total Revenue</p>
              <p className="text-2xl font-bold text-gray-900">{formatCurrency(totalSpent)}</p>
            </div>
            <div className="h-12 w-12 bg-green-100 rounded-full flex items-center justify-center">
              <span className="text-green-600 text-xl">💰</span>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Total Orders</p>
              <p className="text-2xl font-bold text-gray-900">{totalOrders}</p>
            </div>
            <div className="h-12 w-12 bg-purple-100 rounded-full flex items-center justify-center">
              <span className="text-purple-600 text-xl">📦</span>
            </div>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center items-center py-12">
          <LoadingSpinner />
        </div>
      ) : data.length === 0 ? (
        <div className="bg-white rounded-lg shadow p-12 text-center">
          <p className="text-gray-500">No data available for the selected period</p>
        </div>
      ) : (
        <>
          {/* Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Top Customers by Spending */}
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">Top Customers by Spending</h3>
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={chartData} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis type="number" />
                  <YAxis dataKey="name" type="category" width={100} />
                  <Tooltip formatter={(value, name) => [name === 'Total Orders' ? value : formatCurrency(value), name]} />
                  <Legend />
                  <Bar dataKey="spent" fill="#10B981" name="Total Spent (LKR)" />
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Top Customers by Orders */}
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">Top Customers by Orders</h3>
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={chartData} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis type="number" />
                  <YAxis dataKey="name" type="category" width={100} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="orders" fill="#3B82F6" name="Total Orders" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Data Table */}
          <div className="bg-white rounded-lg shadow overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200">
              <h3 className="text-lg font-semibold text-gray-900">Top Customers</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Rank
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Customer Name
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Phone Number
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Total Orders
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Total Spent
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Avg Order Value
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {data.map((item, index) => (
                    <tr key={index} className="hover:bg-gray-50">
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {index + 1}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {item.customerName || 'Unknown'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {item.phoneNumber || 'N/A'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {item.totalOrders}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {formatCurrency(item.totalSpent)}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {formatCurrency(item.averageOrderValue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default CustomerReport;

