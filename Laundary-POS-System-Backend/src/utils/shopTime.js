/**
 * Calendar maths in the shop's timezone.
 *
 * The API runs in UTC (Vercel), but "today" and "this month" must follow the
 * shop's clock (Sri Lanka, UTC+05:30) or the figures shift by 5½ hours: an
 * order placed at 02:00 local time would land on the previous day.
 *
 * The browser may send ?tz=<Date#getTimezoneOffset()> (minutes *behind* UTC,
 * e.g. -330 for Sri Lanka). Without it the shop default is used, set with
 * SHOP_UTC_OFFSET_MINUTES (minutes *ahead* of UTC, default 330).
 */
const DEFAULT_OFFSET = (() => {
  const n = parseInt(process.env.SHOP_UTC_OFFSET_MINUTES, 10);
  return Number.isNaN(n) ? 330 : n;
})();

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** Minutes ahead of UTC, from a browser ?tz value or the shop default. */
const resolveOffset = (tz) => {
  const n = parseInt(tz, 10);
  if (Number.isNaN(n) || n < -840 || n > 840) return DEFAULT_OFFSET;
  return -n;
};

/** Local calendar parts (year, month 0-11, day) of an instant. */
const localParts = (date, offset) => {
  const shifted = new Date(date.getTime() + offset * MINUTE);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() };
};

/** UTC instant of local midnight for the given local calendar date. */
const localMidnight = (year, month, day, offset) => new Date(Date.UTC(year, month, day) - offset * MINUTE);

const startOfDay = (date = new Date(), offset = DEFAULT_OFFSET) => {
  const { year, month, day } = localParts(date, offset);
  return localMidnight(year, month, day, offset);
};

const endOfDay = (date = new Date(), offset = DEFAULT_OFFSET) =>
  new Date(startOfDay(date, offset).getTime() + DAY - 1);

/** Local midnight on the 1st of the month, monthDelta months from date's month. */
const startOfMonth = (date = new Date(), offset = DEFAULT_OFFSET, monthDelta = 0) => {
  const { year, month } = localParts(date, offset);
  return localMidnight(year, month + monthDelta, 1, offset);
};

/** "+05:30" style zone for MongoDB date operators. */
const mongoTimezone = (offset = DEFAULT_OFFSET) => {
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
};

const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * createdAt-style range from ?startDate&endDate. Bare YYYY-MM-DD dates are
 * whole local days; the end bound covers its entire day. null when neither.
 */
const buildDateRange = (startDate, endDate, offset = DEFAULT_OFFSET) => {
  const range = {};
  const toBound = (value, end) => {
    if (BARE_DATE.test(String(value))) {
      const [y, m, d] = String(value).split('-').map(Number);
      const start = localMidnight(y, m - 1, d, offset);
      return end ? new Date(start.getTime() + DAY - 1) : start;
    }
    return new Date(value);
  };
  if (startDate) {
    const start = toBound(startDate, false);
    if (!Number.isNaN(start.getTime())) range.$gte = start;
  }
  if (endDate) {
    const end = toBound(endDate, true);
    if (!Number.isNaN(end.getTime())) range.$lte = end;
  }
  return Object.keys(range).length ? range : null;
};

module.exports = {
  DEFAULT_OFFSET,
  DAY,
  resolveOffset,
  startOfDay,
  endOfDay,
  startOfMonth,
  mongoTimezone,
  buildDateRange
};
