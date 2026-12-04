import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Application from 'expo-application';
import {
  addProgressListener,
  canInstall,
  consumeUpdated,
  downloadApk,
  installApk,
  isApkBuild,
  markUpdating,
  openInstallSettings,
} from '../../../modules/apk-updater';
import { logBreadcrumb } from '../utils/crashlytics';

const MANIFEST_URL = process.env.EXPO_PUBLIC_APK_MANIFEST_URL?.trim() ?? '';

const CHECK_EVERY_MS = 15 * 60 * 1000;
const SNOOZE_MS = 24 * 60 * 60 * 1000;
const SNOOZE_KEY = '@traffic_app_apk_update_later';

export interface ApkRelease {
  versionCode: number;
  versionName: string;
  url: string;
  sha256: string;
  size: number;
  notes: string;
  required: boolean;
}

export type ApkUpdatePhase =
  | 'idle'
  | 'offer'
  | 'downloading'
  | 'permission'
  | 'ready'
  | 'error'
  | 'updated';

const log = (message: string) => {
  console.log(`apk-update: ${message}`);
  logBreadcrumb(`apk-update: ${message}`);
};

function parseRelease(m: any): ApkRelease | null {
  if (!m || m.held === true) return null;
  const versionCode = Number(m.version_code);
  const file = typeof m.file === 'string' ? m.file.replace(/^.*\//, '') : '';
  const sha256 = typeof m.sha256 === 'string' ? m.sha256.trim().toLowerCase() : '';
  if (!Number.isInteger(versionCode) || versionCode <= 0 || !file.endsWith('.apk')) return null;
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  const base = MANIFEST_URL.replace(/[^/]*$/, '');
  return {
    versionCode,
    versionName: String(m.version_name || versionCode),
    url: base + encodeURIComponent(file),
    sha256,
    size: Number(m.size) || 0,
    notes: String(m.notes || '').trim(),
    required: m.required === true,
  };
}

export function useApkUpdate() {
  const enabled = isApkBuild();
  const [phase, setPhase] = useState<ApkUpdatePhase>('idle');
  const [release, setRelease] = useState<ApkRelease | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [updatedTo, setUpdatedTo] = useState<string | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const lastCheckRef = useRef(0);
  const checkingRef = useRef(false);

  const check = useCallback(async () => {
    if (!enabled || !MANIFEST_URL || checkingRef.current) return;
    if (phaseRef.current !== 'idle') return;
    checkingRef.current = true;
    lastCheckRef.current = Date.now();
    try {
      const res = await fetch(`${MANIFEST_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) {
        log(`manifest HTTP ${res.status}`);
        return;
      }
      const next = parseRelease(await res.json());
      const current = Number(Application.nativeBuildVersion) || 0;
      if (!next || next.versionCode <= current) return;

      if (!next.required) {
        const raw = await AsyncStorage.getItem(SNOOZE_KEY).catch(() => null);
        const snooze = raw ? (JSON.parse(raw) as { code: number; until: number }) : null;
        if (snooze && snooze.code === next.versionCode && Date.now() < snooze.until) return;
      }

      log(`offer ${current} -> ${next.versionCode}${next.required ? ' (required)' : ''}`);
      setRelease(next);
      if (phaseRef.current === 'idle') setPhase('offer');
    } catch (e) {
      log(`check failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      checkingRef.current = false;
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const version = consumeUpdated();
    if (version) {
      log(`updated to ${version}`);
      setUpdatedTo(version);
      setPhase('updated');
    }
    void check();
  }, [enabled, check]);

  const doInstall = useCallback(() => {
    if (!release) return;
    if (!canInstall()) {
      setPhase('permission');
      return;
    }
    log(`installing ${release.versionCode}`);
    markUpdating(release.versionCode);
    setPhase('ready');
    installApk();
  }, [release]);

  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (phaseRef.current === 'permission' && canInstall()) {
        doInstall();
        return;
      }
      if (Date.now() - lastCheckRef.current >= CHECK_EVERY_MS) void check();
    });
    return () => sub.remove();
  }, [enabled, check, doInstall]);

  const download = useCallback(async () => {
    if (!release) return;
    setProgress({ done: 0, total: release.size });
    setPhase('downloading');
    const sub = addProgressListener((p) =>
      setProgress({ done: p.done, total: p.total > 0 ? p.total : release.size })
    );
    try {
      await downloadApk(release.url, release.sha256);
      log(`downloaded ${release.versionCode}`);
      setPhase('ready');
    } catch (e) {
      log(`download failed: ${e instanceof Error ? e.message : String(e)}`);
      setPhase('error');
    } finally {
      sub.remove();
    }
  }, [release]);

  const later = useCallback(() => {
    if (release && !release.required) {
      AsyncStorage.setItem(
        SNOOZE_KEY,
        JSON.stringify({ code: release.versionCode, until: Date.now() + SNOOZE_MS })
      ).catch(() => undefined);
    }
    setPhase('idle');
  }, [release]);

  const allowInstalls = useCallback(() => {
    openInstallSettings();
  }, []);

  const dismissUpdated = useCallback(() => {
    setUpdatedTo(null);
    phaseRef.current = 'idle';
    setPhase('idle');
    void check();
  }, [check]);

  return {
    enabled,
    phase,
    release,
    progress,
    updatedTo,
    download,
    install: doInstall,
    allowInstalls,
    later,
    dismissUpdated,
  };
}
