import React from 'react';

// The header at the top of every page: title on the left, page actions on the right,
// optional tools underneath (date navigation, filters, section tabs).
export default function PageBand({
  title, subtitle, actions, children,
}) {
  return (
    <header className="page-head">
      <div className="page-head-row">
        <div className="page-head-title">
          {subtitle && <p className="page-head-sub">{subtitle}</p>}
          <h1>{title}</h1>
        </div>
        {actions && <div className="page-head-actions">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
