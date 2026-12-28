import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { getPageGeometry } from '../../services/printerSettings';
import { renderPagesHtml, receiptCss } from '../../utils/receipt/renderHtml';

const CSS_PX_PER_IN = 96;
const PAGE_WIDTH_IN = 9.5;

/**
 * Paper-accurate preview of dot-matrix pages: same columns, line breaks and
 * page breaks as the printout, scaled to fit the container.
 */
const ReceiptPreview = ({ pages, settings, className = '' }) => {
  const containerRef = useRef(null);
  const [scale, setScale] = useState(0.7);
  const geometry = getPageGeometry(settings);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const update = () => setScale(Math.min(1, el.clientWidth / (PAGE_WIDTH_IN * CSS_PX_PER_IN)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const html = useMemo(() => renderPagesHtml(pages), [pages]);
  const css = useMemo(() => receiptCss(settings), [settings]);
  const pageHeightPx = geometry.heightIn * CSS_PX_PER_IN;
  const gapPx = 16;
  const totalHeight = pages.length * pageHeightPx + (pages.length - 1) * gapPx;

  return (
    <div ref={containerRef} className={className}>
      <style>{`
        ${css}
        .rc-preview .rc-page {
          background:
            radial-gradient(circle at 0.25in 0.25in, #e5e7eb 0.08in, transparent 0.09in) 0 0 / 0.5in 0.5in repeat-y,
            radial-gradient(circle at 0.25in 0.25in, #e5e7eb 0.08in, transparent 0.09in) 100% 0 / 0.5in 0.5in repeat-y,
            #fff;
          box-shadow: 0 1px 3px rgba(0,0,0,0.12);
          margin-bottom: ${gapPx}px;
          border-bottom: 2px dashed #cbd5e1;
        }
        .rc-preview .rc-page::before {
          content: 'printer starts below the perforation';
          position: absolute; left: 0.75in; right: 0.75in; top: 0;
          height: ${geometry.offsetLines / geometry.lpi}in;
          display: ${geometry.offsetLines > 0 ? 'flex' : 'none'};
          align-items: center; justify-content: center;
          font: 600 0.12in system-ui, sans-serif; letter-spacing: 0.02em;
          color: #94a3b8; text-transform: uppercase;
          background: repeating-linear-gradient(135deg, #f8fafc 0 6px, #eef2f7 6px 12px);
          border-bottom: 1px dashed #cbd5e1;
        }
      `}</style>
      <div style={{ height: totalHeight * scale, overflow: 'hidden' }}>
        <div
          className="rc-preview"
          style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: `${PAGE_WIDTH_IN}in` }}
          // Content is escaped by renderPagesHtml
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
};

ReceiptPreview.propTypes = {
  pages: PropTypes.array.isRequired,
  settings: PropTypes.object.isRequired,
  className: PropTypes.string,
};

export default ReceiptPreview;
