import React, { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
  PrinterIcon, ArrowPathIcon, CheckCircleIcon, XCircleIcon, AdjustmentsHorizontalIcon,
  DocumentTextIcon, InformationCircleIcon,
} from '@heroicons/react/24/outline';
import Button from '../components/ui/Button';
import ReceiptPreview from '../components/print/ReceiptPreview';
import {
  loadPrinterSettings, savePrinterSettings, resetPrinterSettings, getPageGeometry,
  PAPER_PRESETS, CPI_OPTIONS, LINE_SPACING_OPTIONS,
} from '../services/printerSettings';
import { checkAgent, listPrinters, printPages } from '../services/printService';
import { buildSampleReceipt, buildAlignmentPage } from '../utils/receipt/testPages';
import { LOGO_OPTIONS } from '../utils/receipt/logo';

const fieldClass = 'w-full rounded-xl border border-gray-300 px-3 py-2 text-sm focus:border-[#fe7f2d] focus:ring-[#fe7f2d]';
const labelClass = 'block text-sm font-medium text-gray-700 mb-1';

const Section = ({ icon: Icon, title, children, right }) => (
  <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 space-y-4">
    <div className="flex items-center justify-between">
      <h2 className="flex items-center gap-2 text-base font-semibold text-[#233d4d]">
        <Icon className="h-5 w-5 text-[#fe7f2d]" />
        {title}
      </h2>
      {right}
    </div>
    {children}
  </div>
);

const NumberField = ({ label, value, onChange, min, max, step = 1, hint }) => (
  <div>
    <label className={labelClass}>{label}</label>
    <input
      type="number"
      className={fieldClass}
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
    />
    {hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
  </div>
);

const PrinterSettings = () => {
  const [settings, setSettings] = useState(loadPrinterSettings);
  const [saved, setSaved] = useState(loadPrinterSettings);
  const [agent, setAgent] = useState({ state: 'checking' }); // checking | online | offline
  const [printers, setPrinters] = useState([]);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [busy, setBusy] = useState(null); // 'sample' | 'align'

  const set = (key) => (value) => setSettings((s) => ({ ...s, [key]: value }));
  const dirty = JSON.stringify(settings) !== JSON.stringify(saved);
  const geometry = getPageGeometry(settings);

  const refreshAgent = useCallback(async () => {
    setAgent({ state: 'checking' });
    try {
      const health = await checkAgent(settings);
      setAgent({ state: 'online', version: health.version });
      setLoadingPrinters(true);
      try {
        setPrinters(await listPrinters(settings));
      } finally {
        setLoadingPrinters(false);
      }
    } catch (error) {
      setAgent({ state: 'offline', message: error.message, blocked: !error.unreachable });
      setPrinters([]);
    }
  }, [settings.agentUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (settings.method === 'agent') refreshAgent();
  }, [settings.method, refreshAgent]);

  const samplePages = useMemo(() => buildSampleReceipt(settings), [settings]);

  const handleSave = () => {
    const next = savePrinterSettings(settings);
    setSettings(next);
    setSaved(next);
    toast.success('Printer settings saved for this computer');
  };

  const handleReset = () => {
    const next = resetPrinterSettings();
    setSettings(next);
    setSaved(next);
    toast.success('Printer settings reset to defaults');
  };

  const runTest = async (kind) => {
    setBusy(kind);
    try {
      const pages = kind === 'align' ? buildAlignmentPage(settings) : samplePages;
      const result = await printPages(pages, {
        settings: { ...settings, copies: 1 },
        jobName: kind === 'align' ? 'Fold Fox alignment test' : 'Fold Fox test receipt',
      });
      if (result.method === 'agent') toast.success(`Sent to ${result.printer}`);
      else if (result.fellBack) toast('Print Agent offline - used the browser print dialog.', { icon: '!' });
    } catch (error) {
      toast.error(error.message || 'Test print failed');
    } finally {
      setBusy(null);
    }
  };

  const agentBadge = {
    checking: <span className="flex items-center gap-1 text-sm text-gray-500"><ArrowPathIcon className="h-4 w-4 animate-spin" />Checking...</span>,
    online: <span className="flex items-center gap-1 text-sm text-green-600"><CheckCircleIcon className="h-5 w-5" />Connected{agent.version ? ` (v${agent.version})` : ''}</span>,
    offline: <span className="flex items-center gap-1 text-sm text-red-600"><XCircleIcon className="h-5 w-5" />{agent.blocked ? 'Site not allowed' : 'Not running'}</span>,
  }[agent.state];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#233d4d]">Printer Settings</h1>
          <p className="text-sm text-gray-500">
            Receipt printer for <strong>this computer</strong> (Epson LQ-310, 3-ply continuous paper). Saved in this browser only.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={handleReset}>Reset</Button>
          <Button onClick={handleSave} disabled={!dirty}>{dirty ? 'Save settings' : 'Saved'}</Button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        <div className="xl:col-span-2 space-y-6">
          {/* Connection */}
          <Section
            icon={PrinterIcon}
            title="Connection"
            right={settings.method === 'agent' && agentBadge}
          >
            <div className="grid grid-cols-2 gap-2">
              {[
                { value: 'agent', title: 'Print Agent', desc: 'One click, no dialog. Recommended.' },
                { value: 'browser', title: 'Browser dialog', desc: 'No install. Slower, manual setup.' },
              ].map((opt) => (
                <button
                  type="button"
                  key={opt.value}
                  onClick={() => set('method')(opt.value)}
                  className={`rounded-xl border-2 p-3 text-left transition ${settings.method === opt.value ? 'border-[#fe7f2d] bg-orange-50' : 'border-gray-200 hover:border-gray-300'}`}
                >
                  <div className="text-sm font-semibold text-[#233d4d]">{opt.title}</div>
                  <div className="text-xs text-gray-500">{opt.desc}</div>
                </button>
              ))}
            </div>

            {settings.method === 'agent' && (
              <>
                {agent.state === 'offline' && (
                  <div className="rounded-xl bg-red-50 border border-red-100 p-3 text-xs text-red-700 space-y-1">
                    <p>{agent.message}</p>
                    {!agent.blocked && (
                    <p>
                      Start it from the Print Agent folder (<code>install.bat</code>). If Chrome asked to
                      &quot;access other apps and services on this device&quot;, choose <strong>Allow</strong>.
                    </p>
                    )}
                  </div>
                )}
                <div>
                  <label className={labelClass}>Printer</label>
                  <div className="flex gap-2">
                    <select
                      className={fieldClass}
                      value={settings.printerName}
                      onChange={(e) => set('printerName')(e.target.value)}
                      disabled={agent.state !== 'online'}
                    >
                      <option value="">Windows default printer</option>
                      {printers.map((p) => (
                        <option key={p.name} value={p.name}>{p.name}{p.isDefault ? ' (default)' : ''}</option>
                      ))}
                      {settings.printerName && !printers.some((p) => p.name === settings.printerName) && (
                        <option value={settings.printerName}>{settings.printerName} (not found)</option>
                      )}
                    </select>
                    <Button variant="ghost" size="sm" onClick={refreshAgent} title="Refresh" loading={loadingPrinters}>
                      {!loadingPrinters && <ArrowPathIcon className="h-4 w-4" />}
                    </Button>
                  </div>
                </div>
                <div>
                  <label className={labelClass}>Agent address</label>
                  <input className={fieldClass} value={settings.agentUrl} onChange={(e) => set('agentUrl')(e.target.value)} />
                </div>
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    className="rounded text-[#fe7f2d] focus:ring-[#fe7f2d]"
                    checked={settings.fallbackToBrowser}
                    onChange={(e) => set('fallbackToBrowser')(e.target.checked)}
                  />
                  If the agent is not running, use the browser print dialog
                </label>
              </>
            )}

            {settings.method === 'browser' && (
              <div className="rounded-xl bg-amber-50 border border-amber-100 p-3 text-xs text-amber-800">
                In the print dialog choose the LQ-310, set paper size to a custom 9.5 x {geometry.heightIn} in form,
                margins &quot;None&quot; and scale 100%. Output is printed as graphics, so it is slower and lighter on the carbon copies.
              </div>
            )}
          </Section>

          {/* Paper & layout */}
          <Section icon={AdjustmentsHorizontalIcon} title="Paper & layout">
            <div>
              <label className={labelClass}>Paper</label>
              <select className={fieldClass} value={settings.paper} onChange={(e) => set('paper')(e.target.value)}>
                {Object.entries(PAPER_PRESETS).map(([key, p]) => <option key={key} value={key}>{p.label}</option>)}
              </select>
            </div>
            {settings.paper === 'custom' && (
              <NumberField label="Page height (inches)" value={settings.customHeightIn} onChange={set('customHeightIn')} min={2} max={22} step={0.5} />
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Character size</label>
                <select className={fieldClass} value={settings.cpi} onChange={(e) => set('cpi')(Number(e.target.value))}>
                  {CPI_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <label className={labelClass}>Line spacing</label>
                <select className={fieldClass} value={settings.lineSpacing} onChange={(e) => set('lineSpacing')(Number(e.target.value))}>
                  {LINE_SPACING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <label className={labelClass}>Print quality</label>
                <select className={fieldClass} value={settings.quality} onChange={(e) => set('quality')(e.target.value)}>
                  <option value="draft">Draft - fast</option>
                  <option value="nlq">Letter quality - slower</option>
                </select>
              </div>
              <NumberField
                label="Print passes"
                value={settings.copies}
                onChange={set('copies')}
                min={1}
                max={3}
                hint="3-ply paper gives 3 copies per pass"
              />
              <NumberField
                label="Top offset (inches)"
                value={settings.topOffsetIn}
                onChange={set('topOffsetIn')}
                min={0}
                max={2}
                step={0.125}
                hint="Perforation to first line. Raise if the last line spills"
              />
              <NumberField label="Top margin (lines)" value={settings.topMarginLines} onChange={set('topMarginLines')} min={0} max={10} />
              <NumberField label="Bottom margin (lines)" value={settings.bottomMarginLines} onChange={set('bottomMarginLines')} min={0} max={10} />
              <NumberField label="Left offset (columns)" value={settings.leftMarginCols} onChange={set('leftMarginCols')} min={0} max={20} />
            </div>
            <p className="text-xs text-gray-500">
              {geometry.columns} columns x {geometry.bodyLines} lines per {geometry.heightIn}&quot; page
              (the thank-you footer always sits at the bottom, ending just above the perforation).
              Long orders continue on the next page automatically.
            </p>
          </Section>

          {/* Receipt text */}
          <Section icon={DocumentTextIcon} title="Receipt text">
            <div>
              <label className={labelClass}>Logo (top left)</label>
              <select className={fieldClass} value={settings.logo} onChange={(e) => set('logo')(e.target.value)}>
                {LOGO_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <p className="mt-1 text-xs text-gray-500">Printed as graphics beside the shop name. Large looks sharper but leaves about one item line less per sheet.</p>
            </div>
            <div>
              <label className={labelClass}>Copy note (bottom left)</label>
              <input className={fieldClass} value={settings.copyNote} maxLength={60} onChange={(e) => set('copyNote')(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Footer message</label>
              <input className={fieldClass} value={settings.footerMessage} maxLength={90} onChange={(e) => set('footerMessage')(e.target.value)} />
            </div>
            <p className="text-xs text-gray-500">English only: the printer&apos;s built-in fonts can&apos;t print Sinhala/Tamil or emoji, so such characters are removed.</p>
          </Section>
        </div>

        {/* Preview & tests */}
        <div className="xl:col-span-3 space-y-6">
          <Section
            icon={PrinterIcon}
            title="Preview (sample receipt)"
            right={(
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => runTest('align')} loading={busy === 'align'} disabled={!!busy}>
                  Alignment page
                </Button>
                <Button size="sm" onClick={() => runTest('sample')} loading={busy === 'sample'} disabled={!!busy}>
                  Test print
                </Button>
              </div>
            )}
          >
            <div className="rounded-xl bg-slate-100 p-3">
              <ReceiptPreview pages={samplePages} settings={settings} />
            </div>
            {dirty && <p className="text-xs text-amber-600">Test prints use the settings above, even before you save.</p>}
          </Section>

          <Section icon={InformationCircleIcon} title="First-time setup">
            <ol className="list-decimal pl-5 space-y-1.5 text-sm text-gray-700">
              <li>Install the Epson LQ-310 driver and connect the printer by USB. Print a Windows test page once.</li>
              <li>Install Node.js (LTS) from nodejs.org.</li>
              <li>Copy the <code>Laundary-POS-Print-Agent</code> folder to <code>C:\FoldFoxPrintAgent</code> and double-click <code>install.bat</code>. It starts with Windows from then on.</li>
              <li>Open this page in Chrome, choose <strong>Allow</strong> if asked about local device access, pick the LQ-310 above and save.</li>
              <li>On the printer (Default Settings mode), turn <strong>Auto tear off ON</strong> and set the tractor <strong>page length to 5.5&quot;</strong>. After each receipt the printer moves the perforation to the tear bar, then pulls the paper back before the next one, so no paper is wasted.</li>
              <li>Load the 3-ply paper with a perforation just above the print head and print the <strong>Alignment page</strong>. If its LAST LINE goes onto the next sheet, raise the <strong>Top offset</strong> by 0.125&quot;; if there is space under it, lower it. If the tear lands off the perforation, adjust the printer&apos;s own tear-off position.</li>
            </ol>
          </Section>
        </div>
      </div>
    </div>
  );
};

export default PrinterSettings;
