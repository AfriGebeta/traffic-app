const FORCE_IN_RELEASE = true;
const ENABLED = __DEV__ || FORCE_IN_RELEASE;
const INTERVAL_MS = 2000;

const counts: Record<string, number> = {};
const times: Record<string, number> = {};
let started = false;
let lagSum = 0;
let lagMax = 0;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const flush = () => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(counts)) out[k] = v;
    for (const [k, v] of Object.entries(times)) out[`${k}.ms`] = Math.round(v);
    out['js.lag.sum.ms'] = Math.round(lagSum);
    out['js.lag.max.ms'] = Math.round(lagMax);
    console.warn(`[navperf ${INTERVAL_MS / 1000}s] ` + JSON.stringify(out));
    for (const k of Object.keys(counts)) delete counts[k];
    for (const k of Object.keys(times)) delete times[k];
    lagSum = 0;
    lagMax = 0;
    setTimeout(flush, INTERVAL_MS);
};

const start = () => {
    if (started) return;
    started = true;
    setTimeout(flush, INTERVAL_MS);
    let expected = now() + 100;
    const probe = () => {
        const t = now();
        const late = Math.max(0, t - expected);
        lagSum += late;
        if (late > lagMax) lagMax = late;
        expected = t + 100;
        setTimeout(probe, 100);
    };
    setTimeout(probe, 100);
};

export const navPerf = (key: string) => {
    if (!ENABLED) return;
    start();
    counts[key] = (counts[key] ?? 0) + 1;
};

export const navPerfTime = (key: string, ms: number) => {
    if (!ENABLED) return;
    start();
    times[key] = (times[key] ?? 0) + ms;
    counts[key] = (counts[key] ?? 0) + 1;
};

export const navPerfStart = (key: string): (() => void) => {
    if (!ENABLED) return () => {};
    const t0 = now();
    return () => navPerfTime(key, now() - t0);
};

export const navPerfNow = () => (ENABLED ? now() : 0);
export const navPerfEnabled = ENABLED;
