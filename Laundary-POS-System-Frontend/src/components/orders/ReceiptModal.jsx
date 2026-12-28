import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  PrinterIcon, EnvelopeIcon, ClipboardDocumentIcon, Cog6ToothIcon, ComputerDesktopIcon,
} from '@heroicons/react/24/outline';
import toast from 'react-hot-toast';
import { ordersAPI } from '../../services/api';
import { ROUTES } from '../../constants';
import { loadPrinterSettings } from '../../services/printerSettings';
import { printOrderReceipt, printInBrowser } from '../../services/printService';
import { buildReceipt, receiptToText } from '../../utils/receipt/buildReceipt';
import { fmtDateTime } from '../../utils/receipt/text';
import ReceiptPreview from '../print/ReceiptPreview';
import Button from '../ui/Button';
import Modal from '../ui/Modal';

const ReceiptModal = ({ isOpen, onClose, order, onPrinted }) => {
  const [isSending, setIsSending] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const settings = useMemo(() => loadPrinterSettings(), [isOpen]); // re-read each time it opens

  const printCount = Number(order?.printCount) || 0;
  const isReprint = printCount > 0;
  const receipt = useMemo(
    () => (order ? buildReceipt(order, { isReprint, settings }) : null),
    [order, isReprint, settings],
  );

  const handlePrint = useCallback(async () => {
    if (!order || isPrinting) return;
    setIsPrinting(true);
    try {
      const result = await printOrderReceipt(order, { settings });
      if (result.method === 'agent') {
        toast.success(`Receipt sent to ${result.printer || 'printer'}`);
      } else if (result.fellBack) {
        toast('Print Agent not running - opened the browser print dialog instead.', { icon: '!' });
      }
      onPrinted?.(result);
    } catch (error) {
      toast.error(error.message || 'Printing failed');
    } finally {
      setIsPrinting(false);
    }
  }, [order, settings, isPrinting, onPrinted]);

  // Ctrl/Cmd+P prints straight to the receipt printer while the modal is open.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        handlePrint();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, handlePrint]);

  if (!order || !receipt) return null;

  const customerEmail = order.customer?.email || order.customerInfo?.email;

  const handleBrowserPrint = () => {
    printInBrowser(receipt.pages, settings, `Receipt ${order.orderNumber}`);
  };

  const handleSendEmail = async () => {
    if (!customerEmail || customerEmail.trim() === '') {
      toast.error('Customer email not available');
      return;
    }
    try {
      setIsSending(true);
      const response = await ordersAPI.sendReceipt(order._id, { email: customerEmail });
      if (response.data.success) {
        toast.success(`Receipt sent to ${customerEmail}`);
      } else {
        toast.error(response.data.message || 'Failed to send receipt');
      }
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to send receipt');
    } finally {
      setIsSending(false);
    }
  };

  const handleCopyReceipt = () => {
    navigator.clipboard.writeText(receiptToText(receipt))
      .then(() => toast.success('Receipt copied to clipboard'))
      .catch(() => toast.error('Failed to copy receipt'));
  };

  const pageCount = receipt.pages.length;
  const usingAgent = settings.method === 'agent';

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Receipt" size="xl">
      <div className="space-y-4 max-h-[calc(100vh-180px)] overflow-y-auto pr-1">
        {/* Print status bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm">
          <div className="flex items-center gap-2 text-gray-700">
            <PrinterIcon className="h-4 w-4 text-gray-500" />
            <span>
              {usingAgent ? (settings.printerName || 'Default printer') : 'Browser print dialog'}
              <span className="text-gray-400">
                {' '}· {pageCount} page{pageCount > 1 ? 's' : ''} · {settings.copies > 1 ? `${settings.copies} passes` : '1 pass'}
              </span>
            </span>
          </div>
          <Link to={ROUTES.PRINTER_SETTINGS} onClick={onClose} className="flex items-center gap-1 text-[#fe7f2d] hover:underline">
            <Cog6ToothIcon className="h-4 w-4" /> Printer settings
          </Link>
        </div>

        {isReprint && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
            Printed {printCount} time{printCount > 1 ? 's' : ''} before
            {order.lastPrintedAt ? ` (last: ${fmtDateTime(order.lastPrintedAt)})` : ''}.
            This copy will be marked <strong>REPRINT</strong>.
          </div>
        )}

        {/* Paper-accurate preview */}
        <div className="rounded-xl bg-slate-100 p-3">
          <ReceiptPreview pages={receipt.pages} settings={settings} />
        </div>

        {/* Actions */}
        <div className="flex flex-wrap justify-between items-center gap-3">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={handleCopyReceipt}>
              <ClipboardDocumentIcon className="h-4 w-4" />
              Copy
            </Button>
            {customerEmail && (
              <Button variant="outline" size="sm" onClick={handleSendEmail} disabled={isSending}>
                <EnvelopeIcon className="h-4 w-4" />
                {isSending ? 'Sending...' : 'Email'}
              </Button>
            )}
            {usingAgent && (
              <Button variant="ghost" size="sm" onClick={handleBrowserPrint} title="Use the browser's print dialog instead">
                <ComputerDesktopIcon className="h-4 w-4" />
                Browser print
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Close</Button>
            <Button onClick={handlePrint} loading={isPrinting} title="Ctrl+P">
              {!isPrinting && <PrinterIcon className="h-4 w-4" />}
              {isPrinting ? 'Printing...' : isReprint ? 'Reprint' : 'Print'}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default ReceiptModal;
