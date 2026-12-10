import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { colors } from '../../../shared/theme/colors';

const ROUTE_COLOR_KEY = '@route_color';

export type RouteColorId = 'teal' | 'blue' | 'green' | 'indigo';

export interface RouteColorOption {
    id: RouteColorId;
    labelKey: string;
    main: string;
    alternative: string;
}

// no yellow/amber/red (congestion overlay), orange (brand), purple (walking) or grey (driven line)
export const ROUTE_COLOR_OPTIONS: RouteColorOption[] = [
    { id: 'teal', labelKey: 'route-color-teal', main: colors.route.main, alternative: colors.route.alternative },
    { id: 'blue', labelKey: 'route-color-blue', main: '#2563EB', alternative: '#93B4F5' },
    { id: 'green', labelKey: 'route-color-green', main: '#16A34A', alternative: '#86D19F' },
    { id: 'indigo', labelKey: 'route-color-indigo', main: '#4F46E5', alternative: '#A5A1F2' },
];

export const DEFAULT_ROUTE_COLOR: RouteColorId = 'teal';

const optionById = (id: RouteColorId): RouteColorOption =>
    ROUTE_COLOR_OPTIONS.find((option) => option.id === id) ?? ROUTE_COLOR_OPTIONS[0];

let selected: RouteColorOption = optionById(DEFAULT_ROUTE_COLOR);
const listeners = new Set<() => void>();
let loaded = false;
let changed = false;

const emit = () => listeners.forEach((listener) => listener());

const load = async () => {
    if (loaded) return;
    loaded = true;
    try {
        const stored = await AsyncStorage.getItem(ROUTE_COLOR_KEY);
        if (!changed && stored && ROUTE_COLOR_OPTIONS.some((option) => option.id === stored)) {
            selected = optionById(stored as RouteColorId);
            emit();
        }
    } catch {
        // keep default
    }
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    load();
    return () => {
        listeners.delete(listener);
    };
};

const getSnapshot = () => selected;

export const setRouteColor = async (id: RouteColorId) => {
    loaded = true;
    changed = true;
    selected = optionById(id);
    emit();
    try {
        await AsyncStorage.setItem(ROUTE_COLOR_KEY, id);
    } catch {
        // selection still applies for this session
    }
};

export const useRouteColor = (): RouteColorOption => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
