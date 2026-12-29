import React from 'react';
import { formatCurrency } from '../../utils/helpers';

const EMPLOYMENT_TYPE_LABELS = {
  full_time: 'Full Time',
  part_time: 'Part Time',
  contract: 'Contract',
  intern: 'Intern',
};

// Salary per month, from the amount and how often it's paid
const MONTHLY_FACTOR = { monthly: 1, weekly: 52 / 12, daily: 26 };

/**
 * Figures built from the staff records themselves (the backend keeps no
 * attendance or employment-status data, so those aren't shown).
 */
export const buildStaffStats = (staffList = []) => {
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const employmentTypeBreakdown = {};
  const positionBreakdown = {};
  let recentHires = 0;
  let monthlyPayroll = 0;
  let salaried = 0;

  staffList.forEach((s) => {
    const info = s.employmentInfo || {};
    const type = info.employmentType || 'unspecified';
    employmentTypeBreakdown[type] = (employmentTypeBreakdown[type] || 0) + 1;
    const position = (info.position || 'Unspecified').trim();
    positionBreakdown[position] = (positionBreakdown[position] || 0) + 1;
    if (info.hireDate && new Date(info.hireDate) >= thirtyDaysAgo) recentHires += 1;
    const amount = Number(info.salary?.amount) || 0;
    if (amount > 0) {
      monthlyPayroll += amount * (MONTHLY_FACTOR[info.salary?.paymentFrequency] || 1);
      salaried += 1;
    }
  });

  return {
    totalStaff: staffList.length,
    fullTime: employmentTypeBreakdown.full_time || 0,
    recentHires,
    positions: Object.keys(positionBreakdown).length,
    monthlyPayroll: Math.round(monthlyPayroll),
    salaried,
    employmentTypeBreakdown,
    positionBreakdown,
  };
};

const BreakdownList = ({ title, data, labelFor = (k) => k, emptyText }) => {
  const entries = Object.entries(data || {}).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map(([, n]) => n));
  return (
    <div className="bg-white shadow rounded-lg p-6">
      <h3 className="text-lg font-medium text-gray-900 mb-4">{title}</h3>
      {entries.length > 0 ? (
        <div className="space-y-3">
          {entries.map(([key, count]) => (
            <div key={key} className="flex items-center justify-between">
              <div className="flex items-center">
                <div className="w-3 h-3 bg-green-500 rounded-full mr-3" />
                <span className="text-sm font-medium text-gray-700">{labelFor(key)}</span>
              </div>
              <div className="flex items-center space-x-2">
                <span className="text-sm text-gray-500">{count}</span>
                <div className="w-20 bg-gray-200 rounded-full h-2">
                  <div className="bg-green-500 h-2 rounded-full" style={{ width: `${(count / max) * 100}%` }} />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-center py-8 text-gray-500">{emptyText}</div>
      )}
    </div>
  );
};

const StaffAnalytics = ({ stats }) => {
  if (!stats) {
    return (
      <div className="text-center py-12">
        <div className="text-gray-500">No analytics data available</div>
      </div>
    );
  }

  const cards = [
    { label: 'Total Staff', value: stats.totalStaff, tone: 'blue' },
    { label: 'Full Time', value: stats.fullTime, tone: 'green', note: stats.totalStaff > 0 ? `${Math.round((stats.fullTime / stats.totalStaff) * 100)}% of staff` : null },
    { label: 'Recent Hires', value: stats.recentHires, tone: 'yellow', note: 'Last 30 days' },
    {
      label: 'Monthly Payroll',
      value: formatCurrency(stats.monthlyPayroll || 0),
      tone: 'purple',
      note: stats.salaried < stats.totalStaff ? `${stats.salaried} of ${stats.totalStaff} with a salary set` : 'From salary records',
    },
  ];
  const tones = {
    blue: ['bg-blue-50', 'text-blue-600', 'text-blue-900'],
    green: ['bg-green-50', 'text-green-600', 'text-green-900'],
    yellow: ['bg-yellow-50', 'text-yellow-600', 'text-yellow-900'],
    purple: ['bg-purple-50', 'text-purple-600', 'text-purple-900'],
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => {
          const [bg, label, value] = tones[card.tone];
          return (
            <div key={card.label} className={`${bg} rounded-lg p-4`}>
              <p className={`text-sm font-medium ${label}`}>{card.label}</p>
              <p className={`text-2xl font-bold ${value}`}>{card.value}</p>
              {card.note && <p className={`text-xs ${label} mt-1`}>{card.note}</p>}
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <BreakdownList
          title="Employment Type Breakdown"
          data={stats.employmentTypeBreakdown}
          labelFor={(type) => EMPLOYMENT_TYPE_LABELS[type] || 'Unspecified'}
          emptyText="No employment type data available"
        />
        <BreakdownList
          title={`Positions (${stats.positions})`}
          data={stats.positionBreakdown}
          emptyText="No position data available"
        />
      </div>
    </div>
  );
};

export default StaffAnalytics;
