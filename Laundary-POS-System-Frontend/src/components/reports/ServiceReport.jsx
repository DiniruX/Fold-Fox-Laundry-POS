import React, { useState, useEffect } from 'react';
import {
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { CalendarIcon } from '@heroicons/react/24/outline';
import { getServiceReport, exportServiceReport } from '../../services/reportService';
import LoadingSpinner from '../ui/LoadingSpinner';
import ExportButtons from './ExportButtons';
import toast from 'react-hot-toast';
import { formatOrderAmount } from '../../services/orderService';
import { getClothingCategoryLabel, getStatusLabel } from '../../services/serviceService';

const COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EF4444', '#06B6D4', '#EC4899', '#14B8A6'];

// "wash + dry" → "Wash + Dry"
const formatSteps = (steps) => (steps ? steps.split(' + ').map(getStatusLabel).join(' + ') : '');

const ServiceReport = () => {
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(null); // 'xlsx' | 'pdf' | null
  const [data, setData] = useState([]);
  const [categoryData, setCategoryData] = useState([]);
  const [summary, setSummary] = useState(null);
  const [filters, setFilters] = useState({
    startDate: '',
    endDate: '',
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

      const response = await getServiceReport(params);
      setData(response.serviceData || []);
      setCategoryData(response.categoryData || []);
      setSummary(response.summary || null);
    } catch (error) {
      toast.error('Failed to fetch service report');
      console.error('Error fetching service report:', error);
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

      await exportServiceReport(params, format);
      toast.success(`Report exported as ${format === 'pdf' ? 'PDF' : 'Excel'}`);
    } catch (error) {
      toast.error(error?.message || 'Failed to export report');
      console.error('Error exporting report:', error);
    } finally {
      setExporting(null);
    }
  };

  const revenueChartData = data.slice(0, 10).map((item, index) => ({
    name: item.serviceName?.substring(0, 20) || 'Unknown',
    revenue: item.totalRevenue,
    quantity: item.totalQuantity,
    color: COLORS[index % COLORS.length],
  }));

  const categoryChartData = categoryData.map((item) => ({
    name: getClothingCategoryLabel(item._id),
    value: item.totalRevenue,
  }));

  const totalRevenue = data.reduce((sum, item) => sum + (item.totalRevenue || 0), 0);
  const totalQuantity = data.reduce((sum, item) => sum + (item.totalQuantity || 0), 0);
  const totalWeight = data.reduce((sum, item) => sum + (item.totalWeight || 0), 0);
  // Each order once, however many services it used (summing per-service counts double counts)
  const totalOrders = summary?.totalOrders ?? data.reduce((sum, item) => sum + item.orderCount, 0);

  const formatCurrency = (amount) => formatOrderAmount(amount ?? 0);

  return (
    <div className="space-y-6">
      {/* Enhanced Header with Filters */}
      <div className="bg-gradient-to-br from-orange-50 to-amber-50 rounded-xl shadow-sm p-6 border-l-4 border-orange-500">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="h-10 w-10 rounded-lg flex items-center justify-center shadow" style={{ backgroundColor: '#fe7f2d' }}>
              <span className="text-white text-xl">🔧</span>
            </div>
            <div>
              <h2 className="text-xl font-bold text-gray-900">Service Performance</h2>
              <p className="text-sm text-gray-600">Analyze service popularity and revenue contribution</p>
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
              <p className="text-sm text-gray-600">Total Revenue</p>
              <p className="text-2xl font-bold text-gray-900">{formatCurrency(totalRevenue)}</p>
            </div>
            <div className="h-12 w-12 bg-green-100 rounded-full flex items-center justify-center">
              <span className="text-green-600 text-xl">💰</span>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Total Pieces</p>
              <p className="text-2xl font-bold text-gray-900">{totalQuantity}</p>
              {totalWeight > 0 && <p className="text-xs text-gray-500">+ {totalWeight.toFixed(1)} kg weighed</p>}
            </div>
            <div className="h-12 w-12 bg-blue-100 rounded-full flex items-center justify-center">
              <span className="text-blue-600 text-xl">📦</span>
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
              <span className="text-purple-600 text-xl">📋</span>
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
            {/* Top Services by Revenue */}
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">Top Services by Revenue</h3>
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={revenueChartData} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis type="number" />
                  <YAxis dataKey="name" type="category" width={120} />
                  <Tooltip formatter={(value, name) => [formatCurrency(value), name]} />
                  <Legend />
                  <Bar dataKey="revenue" fill="#10B981" name="Revenue (LKR)">
                    {revenueChartData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Revenue by Category */}
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">Revenue by Clothing Category</h3>
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie
                    data={categoryChartData}
                    cx="50%"
                    cy="50%"
                    labelLine={false}
                    label={({ name, percent }) => `${name}: ${(percent * 100).toFixed(0)}%`}
                    outerRadius={100}
                    fill="#8884d8"
                    dataKey="value"
                  >
                    {categoryChartData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => formatCurrency(value)} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Top Services Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {data.slice(0, 6).map((item, index) => (
              <div key={index} className="bg-white rounded-lg shadow p-4 border-l-4 border-blue-500">
                <div>
                  <p className="text-sm text-gray-600 font-medium">{item.serviceName}</p>
                  <p className="text-xs text-gray-500 mb-2">{formatSteps(item.serviceCategory)}</p>
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    <div>
                      <p className="text-xs text-gray-500">Revenue</p>
                      <p className="text-lg font-bold text-green-600">{formatCurrency(item.totalRevenue)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">{item.totalQuantity > 0 || !item.totalWeight ? 'Pieces' : 'Weight'}</p>
                      <p className="text-lg font-bold text-blue-600">
                        {item.totalQuantity > 0 || !item.totalWeight
                          ? item.totalQuantity
                          : `${Number(item.totalWeight).toFixed(1)} kg`}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Data Table */}
          <div className="bg-white rounded-lg shadow overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200">
              <h3 className="text-lg font-semibold text-gray-900">All Services</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Rank
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Service Name
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Process Steps
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Quantity / Weight
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Total Revenue
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Order Count
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Avg Revenue/Order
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
                        {item.serviceName || 'Unknown'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {formatSteps(item.serviceCategory) || 'N/A'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {item.totalQuantity} pcs{item.totalWeight > 0 ? ` · ${Number(item.totalWeight).toFixed(1)} kg` : ''}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {formatCurrency(item.totalRevenue)}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {item.orderCount}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                        {formatCurrency(item.orderCount > 0 ? item.totalRevenue / item.orderCount : 0)}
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

export default ServiceReport;

