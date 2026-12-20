import { useEffect, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import { post, validationMessages } from '../lib/api.js';

export const CAPACITY_LIMIT = 500;
export const CAPACITY_NOTICE_AT = 498;
export const CAPACITY_WARNING_AT = 499;

export function getCapacityLevel(count) {
    const n = Number(count || 0);
    if (n >= CAPACITY_LIMIT) return 'full';
    if (n === CAPACITY_WARNING_AT) return 'warning';
    if (n === CAPACITY_NOTICE_AT) return 'notice';
    return 'normal';
}

export function isCapacityLimitError(err) {
    return (err?.payload?.code || err?.data?.code) === 'CAPACITY_LIMIT_REACHED';
}

/**
 * Compact table-header option icon button (`database` + live status dot when 498/499/500).
 * Opens a clean popover showing capacity notifications, live usage meter, and a
 * manual trigger button for the single-page 2-Step Backup & Clean Up wizard.
 */
export function CapacityMenuButton({ label, count, onOpenCleanup }) {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
            if (wrapRef.current && !wrapRef.current.contains(event.target)) {
                setOpen(false);
            }
        };
        const onKey = (event) => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    const n = Number(count || 0);
    const level = getCapacityLevel(n);
    const remaining = Math.max(0, CAPACITY_LIMIT - n);
    const pct = n >= CAPACITY_LIMIT
        ? 100
        : Math.min(99, Math.floor((n / CAPACITY_LIMIT) * 100));

    const statusTitle = level === 'full'
        ? 'Capacity limit reached'
        : level === 'warning'
            ? 'Almost full (1 slot left)'
            : level === 'notice'
                ? 'Approaching capacity (2 slots left)'
                : 'Storage capacity normal';

    const statusDesc = level === 'full'
        ? 'New entries are paused. Back up and delete records to free space.'
        : level === 'warning'
            ? 'Only 1 record remaining before new entries are paused.'
            : level === 'notice'
                ? 'Only 2 records remaining before capacity is reached.'
                : `${remaining} of ${CAPACITY_LIMIT} record slots available for ${label}.`;

    return (
        <div className="capacity-menu-wrap" ref={wrapRef}>
            <button
                type="button"
                className={`icon-btn is-outlined capacity-menu-btn${level !== 'normal' ? ` is-${level}` : ''}`}
                onClick={() => setOpen((v) => !v)}
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-label={`${label} capacity and backup options`}
                title={`${label} capacity (${n} / ${CAPACITY_LIMIT})`}
            >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                </svg>
                {level !== 'normal' && (
                    <span className={`capacity-menu-dot is-${level}`} aria-hidden="true" />
                )}
            </button>

            {open && (
                <div className="capacity-menu-popover" role="dialog" aria-label={`${label} capacity status`}>
                    <div className={`capacity-popover-head is-${level}`}>
                        <span className="capacity-popover-badge" aria-hidden="true">
                            {level === 'normal' || level === 'notice' ? (
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <circle cx="12" cy="12" r="10" />
                                    <line x1="12" y1="16" x2="12" y2="12" />
                                    <line x1="12" y1="8" x2="12.01" y2="8" />
                                </svg>
                            ) : (
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
                                    <line x1="12" y1="9" x2="12" y2="13" />
                                    <line x1="12" y1="17" x2="12.01" y2="17" />
                                </svg>
                            )}
                        </span>
                        <div className="capacity-popover-copy">
                            <strong>{statusTitle}</strong>
                            <span>{statusDesc}</span>
                        </div>
                    </div>

                    <div className="capacity-meter-card">
                        <div className="capacity-meter-head">
                            <span>{label}</span>
                            <strong>{n} / {CAPACITY_LIMIT} ({pct}%)</strong>
                        </div>
                        <div className="capacity-meter-track">
                            <div
                                className={`capacity-meter-fill${level === 'full' ? ' is-full' : level === 'warning' ? ' is-warning' : ''}`}
                                style={{ width: `${pct}%` }}
                            />
                        </div>
                    </div>

                    <button
                        type="button"
                        className={`btn capacity-popover-cta ${level === 'full' ? 'btn-danger' : 'btn-primary'}`}
                        onClick={() => {
                            setOpen(false);
                            onOpenCleanup?.();
                        }}
                    >
                        Backup and Delete
                    </button>
                </div>
            )}
        </div>
    );
}

/**
 * Legacy banner alias kept as no-op export so existing imports never break.
 */
export function CapacityBanner() {
    return null;
}

/**
 * Automatic pop-out dialog when a save reaches 498 (Notice) or 499 (Warning).
 * Gives the Admin a direct shortcut into the 2-Step Backup & Delete wizard
 * or lets them dismiss and continue.
 */
export function CapacityThresholdDialog({ level, label, count, onClose, onOpenCleanup }) {
    if (level !== 'notice' && level !== 'warning') return null;

    const isWarning = level === 'warning';
    const remaining = Math.max(0, CAPACITY_LIMIT - Number(count || 0));

    return (
        <Modal
            bare
            noClose
            ariaLabel={isWarning ? 'Capacity warning' : 'Capacity notice'}
            className="modal-confirm"
            onClose={onClose}
        >
            <div className={`confirm-dialog confirm-dialog-${isWarning ? 'warning' : 'info'}`}>
                <span className="confirm-dialog-icon" aria-hidden="true">
                    {isWarning ? (
                        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
                            <line x1="12" y1="9" x2="12" y2="13" />
                            <line x1="12" y1="17" x2="12.01" y2="17" />
                        </svg>
                    ) : (
                        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="12" cy="12" r="10" />
                            <line x1="12" y1="16" x2="12" y2="12" />
                            <line x1="12" y1="8" x2="12.01" y2="8" />
                        </svg>
                    )}
                </span>
                <div className="confirm-dialog-body">
                    <p className="confirm-dialog-title">
                        {isWarning ? 'Capacity Warning' : 'Capacity Notice'}
                    </p>
                    <p className="muted confirm-dialog-text">
                        <strong>{label}</strong> is now at <strong>{count} / {CAPACITY_LIMIT}</strong> records
                        ({remaining} {remaining === 1 ? 'slot' : 'slots'} left). You can back up and clean up old records now or continue.
                    </p>
                </div>
            </div>
            <div className="modal-actions modal-actions-center">
                <button type="button" className="btn btn-ghost" onClick={onClose}>
                    Later
                </button>
                <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                        onClose?.();
                        onOpenCleanup?.();
                    }}
                >
                    Backup and Delete
                </button>
            </div>
        </Modal>
    );
}

/**
 * Single-modal 2-Card Capacity Cleanup Wizard (zero nested pop-ups):
 * - Top: Current usage bar (smoothly turns green + "(Backed Up)" after Step 1).
 * - Middle: 2 large side-by-side stat cards with action buttons inside each card
 *   (Card 1: "Backup Now" -> Card 2: "Delete All").
 * - Bottom: "Cancel" + "Proceed" (completes & refreshes once cleanup is done).
 */
export function CapacityCleanupModal({ open, module, backupModule, label, count, listedCount, onClose, onCleaned }) {
    const [busyAction, setBusyAction] = useState(null); // null | 'backup' | 'delete'
    const [error, setError] = useState(null);
    const [backupFile, setBackupFile] = useState('');
    const [backupDone, setBackupDone] = useState(false);
    const [deleteDone, setDeleteDone] = useState(false);
    const [deleteResult, setDeleteResult] = useState(null);
    const [emptyNoticeOpen, setEmptyNoticeOpen] = useState(false);

    useEffect(() => {
        if (open) {
            setBusyAction(null);
            setError(null);
            setBackupFile('');
            setBackupDone(false);
            setDeleteDone(false);
            setDeleteResult(null);
            setEmptyNoticeOpen(false);
        }
    }, [open, module]);

    if (!open) return null;

    const busy = busyAction !== null;
    const displayedCount = deleteDone && deleteResult?.status?.current != null
        ? Number(deleteResult.status.current)
        : Number(count || 0);
    const effectiveListedCount = listedCount != null ? Number(listedCount) : displayedCount;
    const pct = displayedCount >= CAPACITY_LIMIT
        ? 100
        : Math.min(99, Math.floor((displayedCount / CAPACITY_LIMIT) * 100));

    const usageLabel = deleteDone
        ? 'Current usage (Cleaned Up)'
        : backupDone
            ? 'Current usage (Backed Up)'
            : 'Current usage';

    async function handleBackupNow() {
        if (busy || backupDone) return;
        if (effectiveListedCount <= 0) {
            setEmptyNoticeOpen(true);
            return;
        }
        setBusyAction('backup');
        setError(null);
        try {
            const targetBackupModule = backupModule || module;
            const res = await post('/api/backups/run', { keep: 7, range: 'all', module: targetBackupModule });
            const matched = String(res?.output || '').match(/(smart-stock-backup-[a-z0-9-]+\.json)/i);
            const filename = res?.backup?.filename || res?.filename || matched?.[1] || `smart-stock-backup-${targetBackupModule}.json`;
            setBackupFile(String(filename).replace(/\.json$/i, ''));
            setBackupDone(true);
        } catch (err) {
            if (err?.status === 409) {
                setBackupFile('Recent backup already saved');
                setBackupDone(true);
            } else {
                setError(validationMessages(err)[0] || err?.message || 'Could not create backup. Please try again.');
            }
        } finally {
            setBusyAction(null);
        }
    }

    async function handleDeleteAll() {
        if (busy || !backupDone || deleteDone) return;
        setBusyAction('delete');
        setError(null);
        try {
            const res = await post('/api/system/capacity-prune', {
                module,
                delete_all: true,
                oldest_count: Math.max(CAPACITY_LIMIT, displayedCount),
            });
            setDeleteResult(res);
            setDeleteDone(true);
            await onCleaned?.(res);
        } catch (err) {
            setError(validationMessages(err)[0] || err?.message || 'Could not delete records.');
        } finally {
            setBusyAction(null);
        }
    }

    function handleProceed() {
        onClose?.();
    }

    return (
        <>
        <Modal
            title={(
                <span className="activity-detail-title">
                    <span className="activity-detail-infoicon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <ellipse cx="12" cy="5" rx="9" ry="3" />
                            <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
                            <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
                        </svg>
                    </span>
                    Backup and Delete ({label})
                </span>
            )}
            className="modal-capacity-wizard"
            noClose
            loading={busy}
            onClose={() => { if (!busy) onClose?.(); }}
        >
            <div className="capacity-wizard">
                <div className={`capacity-meter-card${backupDone ? ' is-backed-up' : ''}`}>
                    <div className="capacity-meter-head">
                        <span className={backupDone ? 'capacity-meter-label-done' : ''}>{usageLabel}</span>
                        <strong>{displayedCount} / {CAPACITY_LIMIT} records ({pct}%)</strong>
                    </div>
                    <div className="capacity-meter-track">
                        <div
                            className={`capacity-meter-fill${backupDone ? ' is-backed-up' : displayedCount >= CAPACITY_LIMIT ? ' is-full' : displayedCount >= CAPACITY_WARNING_AT ? ' is-warning' : ''}`}
                            style={{ width: `${pct}%` }}
                        />
                    </div>
                </div>

                {error && (
                    <div className="capacity-wizard-error" role="alert">
                        {error}
                    </div>
                )}

                <div className="capacity-action-cards">
                    <div className={`capacity-big-card${backupDone ? ' is-done' : ' is-active-backup'}`}>
                        <span className="capacity-big-icon" aria-hidden="true">
                            {backupDone ? (
                                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                </svg>
                            ) : (
                                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <ellipse cx="12" cy="5" rx="9" ry="3" />
                                    <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
                                    <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
                                </svg>
                            )}
                        </span>
                        <strong className="capacity-big-title">1. Archive Backup</strong>
                        <span className="capacity-big-desc">
                            {backupDone
                                ? `Saved as ${backupFile} in Backups.`
                                : `Save a ${label} backup in Backups before deleting.`}
                        </span>
                        <div className="capacity-big-action">
                            {backupDone ? (
                                <span className="capacity-big-pill is-done">✓ Backed Up</span>
                            ) : (
                                <button
                                    type="button"
                                    className="btn btn-primary"
                                    disabled={busy}
                                    onClick={handleBackupNow}
                                >
                                    {busyAction === 'backup' ? 'Backing up…' : 'Backup Now'}
                                </button>
                            )}
                        </div>
                    </div>

                    <div className={`capacity-big-card${deleteDone ? ' is-done' : backupDone ? ' is-active-delete' : ' is-locked'}`}>
                        <span className="capacity-big-icon" aria-hidden="true">
                            {deleteDone ? (
                                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                </svg>
                            ) : (
                                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="3 6 5 6 21 6" />
                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                    <line x1="10" y1="11" x2="10" y2="17" />
                                    <line x1="14" y1="11" x2="14" y2="17" />
                                </svg>
                            )}
                        </span>
                        <strong className="capacity-big-title">2. Batch Delete</strong>
                        <span className="capacity-big-desc">
                            {deleteDone
                                ? (deleteResult?.message || `Permanently deleted all ${label} records.`)
                                : <>Permanently delete all <strong>{displayedCount}</strong> {label} records.{module === 'users' ? ' Default accounts stay safe.' : ''}</>}
                        </span>
                        <div className="capacity-big-action">
                            {deleteDone ? (
                                <span className="capacity-big-pill is-done">✓ Deleted</span>
                            ) : (
                                <button
                                    type="button"
                                    className="btn btn-danger"
                                    disabled={!backupDone || busy}
                                    onClick={handleDeleteAll}
                                >
                                    {busyAction === 'delete' ? 'Deleting…' : 'Delete All'}
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                <div className="modal-actions modal-actions-center">
                    {!deleteDone && busyAction !== 'delete' && (
                        <button
                            type="button"
                            className="btn btn-ghost"
                            disabled={busy}
                            onClick={onClose}
                        >
                            Cancel
                        </button>
                    )}
                    <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!deleteDone || busy}
                        onClick={handleProceed}
                    >
                        Done
                    </button>
                </div>
            </div>
        </Modal>

        {emptyNoticeOpen && (
            <div
                className="capacity-stacked-backdrop"
                role="dialog"
                aria-modal="true"
                aria-labelledby="capacity-empty-title"
                onClick={(e) => {
                    if (e.target === e.currentTarget) setEmptyNoticeOpen(false);
                }}
            >
                <div className="capacity-stacked-modal">
                    <span className="capacity-stacked-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="12" cy="12" r="10" />
                            <line x1="12" y1="16" x2="12" y2="12" />
                            <line x1="12" y1="8" x2="12.01" y2="8" />
                        </svg>
                    </span>
                    <h4 id="capacity-empty-title" className="capacity-stacked-title">
                        No Records to Back Up
                    </h4>
                    <p className="capacity-stacked-desc">
                        {module === 'users'
                            ? 'No other user accounts listed to back up. Default accounts are protected.'
                            : `No ${label} records listed to back up or clean up.`}
                    </p>
                    <div className="modal-actions modal-actions-center">
                        <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => setEmptyNoticeOpen(false)}
                        >
                            OK
                        </button>
                    </div>
                </div>
            </div>
        )}
        </>
    );
}
