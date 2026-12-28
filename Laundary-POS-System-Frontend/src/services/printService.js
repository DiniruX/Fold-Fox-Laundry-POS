/**
 * Sends receipts to the Epson LQ-310.
 *
 *  1. Print Agent (preferred): RAW ESC/P over http://127.0.0.1 -> Windows
 *     spooler -> printer. Silent, fast, exact page length.
 *  2. Browser print (fallback): the same layout via the print dialog.
 */
import { ordersAPI } from './api';
import { loadPrinterSettings } from './printerSettings';
import { buildReceipt } from '../utils/receipt/buildReceipt';
import { encodeEscP, bytesToBase64 } from '../utils/receipt/escp';
import { buildPrintDocument } from '../utils/receipt/renderHtml';

export class PrintAgentError extends Error {
  constructor(message, { unreachable = false } = {}) {
    super(message);
    this.name = 'PrintAgentError';
    this.unreachable = unreachable;
  }
}

async function agentRequest(settings, path, { method = 'GET', body, timeoutMs = 8000 } = {}) {
  const base = (settings.agentUrl || '').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new PrintAgentError(
      'Print Agent is not reachable. Make sure it is running on this computer and that the browser is allowed to access local devices.',
      { unreachable: true },
    );
  } finally {
    clearTimeout(timer);
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new PrintAgentError(data.message || `Print Agent error (${response.status})`);
  }
  return data;
}

const originNotAllowedError = () => new PrintAgentError(
  `Print Agent is running but does not allow this website. Add "${window.location.origin}" to "allowedOrigins" in the agent's config.json, then run install.bat again.`,
);

export const checkAgent = async (settings = loadPrinterSettings()) => {
  const health = await agentRequest(settings, '/health', { timeoutMs: 3000 });
  if (health.originAllowed === false) throw originNotAllowedError();
  return health;
};

export const listPrinters = async (settings = loadPrinterSettings()) =>
  (await agentRequest(settings, '/printers', { timeoutMs: 20000 })).printers || [];

export async function sendToAgent(pages, settings, jobName) {
  const bytes = encodeEscP(pages, settings);
  return agentRequest(settings, '/print', {
    method: 'POST',
    timeoutMs: 45000,
    body: {
      printer: settings.printerName || undefined,
      copies: Number(settings.copies) || 1,
      jobName,
      data: bytesToBase64(bytes),
    },
  });
}

/** Print through the browser dialog using a hidden iframe (no popup blockers). */
export function printInBrowser(pages, settings, title) {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(buildPrintDocument(pages, settings, title));
    doc.close();

    const cleanup = () => setTimeout(() => iframe.remove(), 500);
    iframe.contentWindow.onafterprint = cleanup;
    setTimeout(() => {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
      resolve();
      setTimeout(cleanup, 60000); // in case afterprint never fires
    }, 150);
  });
}

/**
 * Print pages with the configured method.
 * @returns {Promise<{ method: 'agent' | 'browser', printer?: string, fellBack?: boolean }>}
 */
export async function printPages(pages, { settings = loadPrinterSettings(), jobName = 'Fold Fox receipt' } = {}) {
  if (settings.method === 'browser') {
    await printInBrowser(pages, settings, jobName);
    return { method: 'browser' };
  }

  try {
    const result = await sendToAgent(pages, settings, jobName);
    return { method: 'agent', printer: result.printer };
  } catch (error) {
    if (error instanceof PrintAgentError && error.unreachable) {
      // Running but blocking this site? Say so instead of silently falling back.
      await checkAgent(settings).catch((diag) => { if (!diag.unreachable) throw diag; });
    }
    if (error instanceof PrintAgentError && error.unreachable && settings.fallbackToBrowser) {
      await printInBrowser(pages, settings, jobName);
      return { method: 'browser', fellBack: true };
    }
    throw error;
  }
}

/**
 * Print an order's receipt and record it (copies after the first say REPRINT).
 * @returns {Promise<{ method, printer?, fellBack?, printCount?: number }>}
 */
export async function printOrderReceipt(order, { settings = loadPrinterSettings() } = {}) {
  const isReprint = (Number(order.printCount) || 0) > 0;
  const { pages } = buildReceipt(order, { isReprint, settings });
  const result = await printPages(pages, { settings, jobName: `Receipt ${order.orderNumber || ''}`.trim() });

  try {
    const { data } = await ordersAPI.logPrint(order._id);
    return { ...result, printCount: data?.data?.printCount };
  } catch {
    return result; // printing succeeded; the audit counter is best-effort
  }
}
