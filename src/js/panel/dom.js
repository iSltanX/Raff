// The panel's elements, found once (2.1): every module reaches the page
// through these, as the single file did.

export const panelEl = document.getElementById('panel');
export const panelHeaderEl = document.getElementById('panel-header');
export const searchEl = document.getElementById('search');
export const searchClearEl = document.getElementById('search-clear');
export const listEl = document.getElementById('list');
export const panelFeedbackEl = document.getElementById('panel-feedback');

// The two announcement regions, mounted from the start and never replaced: a
// region that appears with its words already in it is not reliably read.
export const feedbackAnnouncerEl = document.getElementById('feedback-announcer');
export const alertAnnouncerEl = document.getElementById('alert-announcer');
export const toastEl = document.getElementById('toast');
export const toastIconEl = document.getElementById('toast-icon');
export const toastMessageEl = document.getElementById('toast-message');
export const toastUndoEl = document.getElementById('toast-undo');
export const toastActionEl = document.getElementById('toast-action');
export const footerHintEl = document.getElementById('footer-hint');
export const filtersEl = document.getElementById('filters');
export const captureStripEl = document.getElementById('capture-strip');
export const settingsBtn = document.getElementById('settings-btn');
export const closeBtn = document.getElementById('panel-close');

// «الرفوف» (phase 12): the band above the footer, and the folders in it.
export const rackShelfEl = document.getElementById('rack-shelf');
export const rackRailEl = document.getElementById('rack-rail');

// The preview beside the panel.

export const previewEl = document.getElementById('preview');
export const previewKindEl = document.getElementById('preview-kind');
export const previewTransformEl = previewEl.querySelector('[data-action="transform"]');
export const previewActionsEl = previewEl.querySelector('[data-action="actions"]');
export const previewLabelBtn = previewEl.querySelector('[data-action="label"]');
export const previewBareLabelRow = document.getElementById('preview-bare-label');
export const previewLabelText = document.getElementById('preview-label-text');
export const labelForm = document.getElementById('preview-label-form');
export const labelInput = document.getElementById('preview-label-input');
export const previewWhenEl = document.getElementById('preview-when');
export const previewSizeEl = document.getElementById('preview-size');
export const previewBodyEl = document.getElementById('preview-body');
export const previewNotesEl = document.getElementById('preview-notes');
export const previewPinLabelEl = document.getElementById('preview-pin-label');

export const transformPop = document.getElementById('transform-pop');
