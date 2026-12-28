import { useQuery } from '@tanstack/react-query';
import { ordersAPI } from './api';

export const DELIVERY_QUERY_KEYS = {
  SCHEDULE: 'calendarSchedule',
};

export const SCHEDULE_TYPES = {
  pickup: { key: 'pickup', label: 'Pickup', plural: 'Pickups', emoji: '📦', color: '#3b82f6', chip: 'bg-blue-100 text-blue-800', doneLabel: 'Picked up', actionLabel: 'Mark picked up', nextStatus: 'received' },
  delivery: { key: 'delivery', label: 'Delivery', plural: 'Deliveries', emoji: '🚚', color: '#14b8a6', chip: 'bg-teal-100 text-teal-800', doneLabel: 'Delivered', actionLabel: 'Mark delivered', nextStatus: 'complete' },
  handover: { key: 'handover', label: 'Shop handover', plural: 'Shop handovers', emoji: '🏪', color: '#8b5cf6', chip: 'bg-purple-100 text-purple-800', doneLabel: 'Handed over', actionLabel: 'Mark handed over', nextStatus: 'complete' },
};

export const toDateKey = (date) => {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const addDays = (date, days) => {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
};

export const startOfDay = (date) => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
};

export const endOfDay = (date) => {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
};

/** Human label for a day relative to today: Today / Tomorrow / Yesterday / weekday date */
export const describeDay = (date) => {
  const key = toDateKey(date);
  const today = toDateKey(new Date());
  if (key === today) return 'Today';
  if (key === toDateKey(addDays(new Date(), 1))) return 'Tomorrow';
  if (key === toDateKey(addDays(new Date(), -1))) return 'Yesterday';
  return new Date(date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
};

/**
 * Pickups, deliveries and shop handovers scheduled between two dates
 * (inclusive, local days), plus required ones that still have no date.
 * Each event: { type, date, done, order }.
 */
export const useDeliverySchedule = (rangeStart, rangeEnd) => {
  const startDate = startOfDay(rangeStart).toISOString();
  const endDate = endOfDay(rangeEnd).toISOString();

  return useQuery({
    queryKey: [DELIVERY_QUERY_KEYS.SCHEDULE, startDate, endDate],
    queryFn: () => ordersAPI.getDeliverySchedule({ startDate, endDate }),
    select: (response) => {
      const data = response.data.data || { events: [], unscheduled: [] };
      const byDay = {};
      (data.events || []).forEach((event) => {
        const key = toDateKey(event.date);
        if (!byDay[key]) byDay[key] = [];
        byDay[key].push(event);
      });
      return { events: data.events || [], unscheduled: data.unscheduled || [], byDay };
    },
    staleTime: 60 * 1000,
    placeholderData: (previous) => previous,
  });
};

export default { useDeliverySchedule, toDateKey, addDays, describeDay, SCHEDULE_TYPES };
