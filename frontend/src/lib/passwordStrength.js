export function evaluatePassword(password = '') {
    const letterCount = (password.match(/[A-Za-z]/g) || []).length;
    const rules = [
        { key: 'letters', label: '6+ letters', met: letterCount >= 6 },
        { key: 'number', label: 'Number', met: /[0-9]/.test(password) },
        { key: 'special', label: 'Special character', met: /[^A-Za-z0-9]/.test(password) },
    ];

    const score = rules.filter((rule) => rule.met).length;
    const meta = [
        null,
        { label: 'Weak', tone: 'weak' },
        { label: 'Medium', tone: 'fair' },
        { label: 'Strong', tone: 'strong' },
    ][score];

    let warning = null;
    if (password.length > 0 && score < 3) {
        if (score <= 1) {
            warning = {
                tone: 'warning',
                title: 'Weak password',
                description:
                    'Your password strength is low. Adding 6+ letters, a number, and a special character will make your account more secure. Do you still want to proceed?',
                confirmLabel: 'Proceed anyway',
            };
        } else {
            const missing = rules.find((rule) => !rule.met)?.label?.toLowerCase();
            warning = {
                tone: 'info',
                title: 'Medium password',
                description: missing
                    ? `Your password strength is medium. Adding ${missing} will make it strong. Do you want to continue with this password?`
                    : 'Your password strength is medium. Do you want to continue with this password?',
                confirmLabel: 'Continue',
            };
        }
    }

    return {
        rules,
        score,
        meta,
        isStrong: score === rules.length,
        warning,
    };
}

export function evaluatePasswordRequirements(password = '') {
    const rules = [
        { key: 'length', label: '8+ characters', met: password.length >= 8 },
        { key: 'uppercase', label: 'Uppercase letter', met: /[A-Z]/.test(password) },
        { key: 'lowercase', label: 'Lowercase letter', met: /[a-z]/.test(password) },
        { key: 'symbol', label: 'Special symbol', met: /[^A-Za-z0-9]/.test(password) },
        { key: 'number', label: 'Number', met: /[0-9]/.test(password) },
    ];

    return {
        rules,
        isValid: rules.every((rule) => rule.met),
    };
}
