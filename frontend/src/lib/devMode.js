import { useSyncExternalStore } from 'react';

/**
 * Dev Mode flag (per browser, persisted in localStorage).
 *
 * When ON, every "Add sample data" kebab option is shown across the admin
 * pages. When OFF, they are all hidden. Turning it ON requires the signed-in
 * admin's password (verified server-side in Settings -> Dev Mode).
 */
const KEY = 'smartstock.devMode';
const listeners = new Set();

function read() {
    try {
        window.localStorage.removeItem(KEY);
    } catch {
        /* ignore */
    }
    return false;
}

let current = false;

function syncDomAttr() {
    if (typeof document === 'undefined') return;
    document.documentElement.removeAttribute('data-dev-mode');
}

syncDomAttr(current);

export function getDevMode() {
    return false;
}

export function setDevMode() {
    current = false;
    syncDomAttr(false);
    read();
}

function subscribe(listener) {
    listeners.add(listener);
    const onStorage = (event) => {
        if (event.key === KEY) {
            current = read();
            syncDomAttr(current);
            listener();
        }
    };
    window.addEventListener('storage', onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
    };
}

export function useDevMode() {
    return useSyncExternalStore(subscribe, getDevMode, () => false);
}
