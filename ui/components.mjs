// Shared UI building blocks: click-triggered (i) popover, segmented control, confirm dialog.

export function renderInfoButton({ id, label, text, openInfoId, placement = 'bottom', esc, ico }) {
  const isOpen = openInfoId === id;
  return `
    <span class="info-wrap">
      <button
        class="info-btn ${isOpen ? 'is-open' : ''}"
        type="button"
        data-action="toggle-info"
        data-info-id="${esc(id)}"
        aria-label="${esc(label)}"
        aria-expanded="${isOpen ? 'true' : 'false'}"
        title="${esc(text)}"
      >${ico('info', 14)}</button>
      ${
        isOpen
          ? `<div class="info-popover ${placement === 'top' ? 'is-top' : ''}" role="tooltip">${esc(text)}</div>`
          : ''
      }
    </span>
  `;
}

export function renderSegmentedControl({ action, dataKey, value, options, esc, ariaLabel }) {
  return `
    <div class="seg" role="radiogroup" ${ariaLabel ? `aria-label="${esc(ariaLabel)}"` : ''}>
      ${options
        .map((opt) => {
          const active = opt.value === value;
          return `
            <button
              class="seg-btn ${active ? 'is-active' : ''}"
              type="button"
              role="radio"
              aria-checked="${active ? 'true' : 'false'}"
              data-action="${esc(action)}"
              data-${esc(dataKey)}="${esc(opt.value)}"
            >${esc(opt.label)}</button>
          `;
        })
        .join('')}
    </div>
  `;
}

export function renderConfirmDialog({ dialog, esc }) {
  if (!dialog) return '';
  return `
    <div class="modal-backdrop" data-action="confirm-cancel">
      <div
        class="modal-card modal-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        data-stop-backdrop="true"
      >
        <div class="modal-head">
          <h2 class="modal-title" id="confirm-title">${esc(dialog.title)}</h2>
        </div>
        <p class="confirm-text">${esc(dialog.message)}</p>
        <div class="confirm-actions">
          <button class="btn-ghost" type="button" data-action="confirm-cancel">${esc(dialog.cancelLabel)}</button>
          <button class="btn-primary" type="button" data-action="confirm-ok">${esc(dialog.confirmLabel)}</button>
        </div>
      </div>
    </div>
  `;
}
