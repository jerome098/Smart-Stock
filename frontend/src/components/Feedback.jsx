import { useEffect, useRef } from 'react';
import { useConfirmBusy } from './ConfirmProvider.jsx';

/** Inline status banner. Renders nothing when there is no message. */
export function Alert({ tone = 'info', children, onClose }) {
    if (!children) {
        return null;
    }

    return (
        <div className={`alert alert-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
            <span>{children}</span>
            {onClose && (
                <button type="button" className="alert-close" onClick={onClose} aria-label="Dismiss">
                    ✕
                </button>
            )}
        </div>
    );
}

/**
 * Keep global toast notifications short and readable (3-second ephemeral banner).
 * Strips verbose trailing notes/extra sentences so toasts stay crisp and never
 * sprawl across 4-5 lines or get cut off mid-word.
 */
function formatShortToast(children) {
    if (typeof children !== 'string') {
        return children;
    }

    let text = children.trim();
    if (!text) return '';

    // Keep first line if multi-line
    const nlIdx = text.indexOf('\n');
    if (nlIdx > 0) {
        text = text.slice(0, nlIdx).trim();
    }

    // Keep first concise sentence if multi-sentence
    const sentenceIdx = text.indexOf('. ');
    if (sentenceIdx > 0 && sentenceIdx < text.length - 2) {
        text = text.slice(0, sentenceIdx + 1).trim();
    }

    // Strip long trailing parenthetical notes when overall text is verbose
    if (text.length > 44) {
        text = text.replace(/\s*\([^)]*\)\.?\s*$/, '').trim();
    }

    return text;
}

/**
 * Floating toast notification, pinned to the bottom-right. Auto-dismisses after
 * `duration` ms and stays put on screen (never shifts page layout or scroll).
 * A progress bar along the bottom edge shrinks over the same `duration`, so the
 * visual countdown and the dismiss timer always stay in step.
 */
export function Toast({ tone = 'success', title = null, children, onClose, duration = 3200 }) {
    // Wait until any active confirmation modal finishes its "Saving…" / "Adding…"
    // animation and closes before displaying the toast and starting its timer.
    const confirmBusy = useConfirmBusy();

    // Keep the latest close handler in a ref: a parent re-render should not
    // restart the countdown (inline arrow handlers change identity every time).
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    const displayText = title ? title : formatShortToast(children);

    useEffect(() => {
        if (!displayText || confirmBusy) {
            return undefined;
        }
        const timer = setTimeout(() => closeRef.current?.(), duration);
        return () => clearTimeout(timer);
    }, [displayText, duration, confirmBusy]);

    if (!displayText || confirmBusy) {
        return null;
    }

    return (
        <div className="toast-stack" aria-live="polite">
            <div
                className={`toast toast-${tone}`}
                role={tone === 'error' ? 'alert' : 'status'}
                style={{ '--toast-duration': `${duration}ms` }}
            >
                <span className="toast-icon" aria-hidden="true">{tone === 'error' ? '!' : '✓'}</span>
                <span className="toast-text">{displayText}</span>
                <button type="button" className="toast-close" onClick={onClose} aria-label="Dismiss">✕</button>
                <span className="toast-progress" aria-hidden="true" />
            </div>
        </div>
    );
}

export function FieldError({ messages }) {
    if (!messages?.length) {
        return null;
    }

    return (
        <ul className="field-errors">
            {messages.map((message, index) => (
                <li key={index}>{message}</li>
            ))}
        </ul>
    );
}

export default Alert;
