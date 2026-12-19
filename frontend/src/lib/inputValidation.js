const EMOJI_PATTERN = /[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u20E3]/u;
const INPUT_SPECIAL_SYMBOL_PATTERN = /[^\p{L}\p{N} ]/u;
const TEXTAREA_SPECIAL_SYMBOL_PATTERN = /[^\p{L}\p{N} \r\n]/u;

const NON_TEXT_INPUT_TYPES = new Set([
    'date',
    'datetime-local',
    'time',
    'month',
    'week',
    'color',
    'range',
    'file',
    'checkbox',
    'radio',
    'hidden',
]);

function isEditableInput(target) {
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

function isEmailField(target) {
    if (target.type === 'email') return true;
    const name = (target.name || '').toLowerCase();
    const autoComplete = (target.autocomplete || '').toLowerCase();
    return name === 'email' || autoComplete === 'email';
}

function isPasswordField(target) {
    if (target.type === 'password') return true;
    const name = (target.name || '').toLowerCase();
    const autoComplete = (target.autocomplete || '').toLowerCase();
    return (
        name === 'password'
        || name === 'password_confirmation'
        || name === 'current_password'
        || autoComplete === 'current-password'
        || autoComplete === 'new-password'
        || target.dataset.allowSpecial === 'true'
    );
}

function hasDisallowedSpecialSymbol(target, text) {
    if (target instanceof HTMLInputElement && NON_TEXT_INPUT_TYPES.has(target.type)) {
        return false;
    }
    if (isEmailField(target) || isPasswordField(target)) {
        return false;
    }
    const pattern = target instanceof HTMLTextAreaElement
        ? TEXTAREA_SPECIAL_SYMBOL_PATTERN
        : INPUT_SPECIAL_SYMBOL_PATTERN;
    return pattern.test(text);
}

function rejectInput(event) {
    event.preventDefault();
}

function numericRules(target) {
    if (target.dataset.numericOnly === 'true') {
        return {
            allowDecimal: false,
            allowNegative: target.dataset.numericSigned === 'true',
        };
    }

    if (target.type === 'number') {
        const step = target.getAttribute('step');
        const min = target.getAttribute('min');
        return {
            allowDecimal: step === 'any' || (step !== null && Number(step) % 1 !== 0),
            allowNegative: min === null || Number(min) < 0,
        };
    }

    if (target.inputMode === 'decimal') {
        return { allowDecimal: true, allowNegative: false };
    }

    return null;
}

function matchesNumericFormat(value, { allowDecimal, allowNegative }) {
    const sign = allowNegative ? '-?' : '';
    const digits = allowDecimal ? '\\d*(?:\\.\\d*)?' : '\\d*';
    return new RegExp(`^${sign}${digits}$`).test(value);
}

function proposedValue(target, insertedText) {
    const value = target.value ?? '';
    if (target.type === 'number' && target.selectionStart === null) {
        return `${value}${insertedText}`;
    }

    const start = target.selectionStart ?? value.length;
    const end = target.selectionEnd ?? start;
    return `${value.slice(0, start)}${insertedText}${value.slice(end)}`;
}

function validateTextForTarget(event, target, text, { isPasteOrDrop = false } = {}) {
    if (EMOJI_PATTERN.test(text)) {
        rejectInput(event);
        return;
    }

    if (isPasteOrDrop && target instanceof HTMLInputElement && target.name === 'username') {
        return;
    }

    const normalizedText = isPasteOrDrop && target instanceof HTMLInputElement
        ? text.replace(/[\r\n]+/g, '')
        : text;

    const rules = numericRules(target);
    if (rules) {
        if (!matchesNumericFormat(proposedValue(target, normalizedText), rules)) {
            rejectInput(event);
        }
        return;
    }

    if (hasDisallowedSpecialSymbol(target, normalizedText)) {
        rejectInput(event);
    }
}

function validateInsertion(event) {
    if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') {
        return;
    }

    const target = event.target;
    if (!isEditableInput(target) || target.disabled || target.readOnly || typeof event.data !== 'string') {
        return;
    }

    validateTextForTarget(event, target, event.data);
}

function validatePaste(event) {
    const target = event.target;
    if (!isEditableInput(target) || target.disabled || target.readOnly) {
        return;
    }

    const pastedText = event.clipboardData?.getData('text/plain') ?? '';
    if (!pastedText) {
        return;
    }

    validateTextForTarget(event, target, pastedText, { isPasteOrDrop: true });
}

function validateDrop(event) {
    const target = event.target;
    if (!isEditableInput(target) || target.disabled || target.readOnly) {
        return;
    }

    const droppedText = event.dataTransfer?.getData('text/plain') ?? '';
    if (!droppedText) {
        return;
    }

    validateTextForTarget(event, target, droppedText, { isPasteOrDrop: true });
}

export function installInputValidation() {
    document.addEventListener('beforeinput', validateInsertion, true);
    document.addEventListener('paste', validatePaste, true);
    document.addEventListener('drop', validateDrop, true);

    return () => {
        document.removeEventListener('beforeinput', validateInsertion, true);
        document.removeEventListener('paste', validatePaste, true);
        document.removeEventListener('drop', validateDrop, true);
    };
}
