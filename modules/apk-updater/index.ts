import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type ApkDownloadProgress = { done: number; total: number };

type ApkUpdaterNative = {
  isApkBuild(): boolean;
  canInstall(): boolean;
  openInstallSettings(): void;
  download(url: string, sha256: string): Promise<boolean>;
  markUpdating(versionCode: number): void;
  install(): void;
  consumeUpdated(): string | null;
  addListener(event: 'onProgress', listener: (progress: ApkDownloadProgress) => void): { remove(): void };
};

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<ApkUpdaterNative>('ApkUpdater') : null;

let apkBuild: boolean | null = null;

export function isApkBuild(): boolean {
  if (apkBuild === null) {
    try {
      apkBuild = native?.isApkBuild() ?? false;
    } catch {
      apkBuild = false;
    }
  }
  return apkBuild;
}

export function canInstall(): boolean {
  try {
    return native?.canInstall() ?? false;
  } catch {
    return false;
  }
}

export function openInstallSettings(): void {
  native?.openInstallSettings();
}

export function downloadApk(url: string, sha256: string): Promise<boolean> {
  if (!native) return Promise.reject(new Error('APK updater not available'));
  return native.download(url, sha256);
}

export function markUpdating(versionCode: number): void {
  native?.markUpdating(versionCode);
}

export function installApk(): void {
  native?.install();
}

export function consumeUpdated(): string | null {
  try {
    return native?.consumeUpdated() ?? null;
  } catch {
    return null;
  }
}

export function addProgressListener(listener: (progress: ApkDownloadProgress) => void): { remove(): void } {
  if (!native) return { remove: () => undefined };
  return native.addListener('onProgress', listener);
}
