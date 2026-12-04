import { Modal, View, Text, Pressable, ScrollView } from 'react-native';
import { colors } from '../shared/theme/colors';
import { DIALOG_MAX_STYLE } from '../shared/layout/modalStyles';
import type { ApkRelease, ApkUpdatePhase } from '../shared/hooks/useApkUpdate';

interface Props {
  visible: boolean;
  phase: ApkUpdatePhase;
  release: ApkRelease | null;
  progress: { done: number; total: number };
  updatedTo: string | null;
  currentVersion: string;
  onDownload: () => void;
  onInstall: () => void;
  onAllowInstalls: () => void;
  onLater: () => void;
  onDismissUpdated: () => void;
}

function formatSize(bytes: number) {
  if (bytes <= 0) return '';
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function Button({ label, primary, onPress }: { label: string; primary?: boolean; onPress: () => void }) {
  return (
    <Pressable
      className="flex-1 rounded-xl py-3 items-center"
      style={primary ? { backgroundColor: colors.primary.main } : undefined}
      onPress={onPress}
    >
      <Text className={primary ? 'text-white font-bold text-base' : 'text-gray-500 font-semibold text-base'}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ApkUpdateDialog({
  visible,
  phase,
  release,
  progress,
  updatedTo,
  currentVersion,
  onDownload,
  onInstall,
  onAllowInstalls,
  onLater,
  onDismissUpdated,
}: Props) {
  if (!visible || phase === 'idle') return null;
  if (phase !== 'updated' && !release) return null;

  const required = !!release?.required;
  const size = formatSize(release?.size ?? 0);
  let title = '';
  let body = '';
  let buttons: { label: string; primary?: boolean; onPress: () => void }[] = [];

  switch (phase) {
    case 'offer':
      title = 'Update Gebeta Maps';
      body =
        `Version ${release!.versionName} is ready${size ? ` (${size})` : ''}. You have ${currentVersion}.` +
        (release!.notes ? `\n\nWhat's new:\n${release!.notes}` : '') +
        (required ? '\n\nThis update is required.' : '');
      buttons = required
        ? [{ label: 'Update now', primary: true, onPress: onDownload }]
        : [
            { label: 'Later', onPress: onLater },
            { label: 'Update now', primary: true, onPress: onDownload },
          ];
      break;
    case 'downloading':
      title = `Downloading version ${release!.versionName}`;
      body = progress.total > 0 ? `${formatSize(progress.done)} of ${formatSize(progress.total)}` : formatSize(progress.done) || 'Starting…';
      break;
    case 'permission':
      title = 'Allow updates';
      body =
        'Android asks once whether Gebeta Maps may install its own updates. ' +
        'On the next screen turn on "Allow from this source", then come back.';
      buttons = [
        { label: 'Not now', onPress: onLater },
        { label: 'Continue', primary: true, onPress: onAllowInstalls },
      ];
      break;
    case 'ready':
      title = `Ready to install version ${release!.versionName}`;
      body =
        'Tap Install, then Update on Android\'s screen.\n\n' +
        'Gebeta Maps closes while it updates. When it\'s done you get "Gebeta Maps updated ✓" with Open.';
      buttons = required
        ? [{ label: 'Install', primary: true, onPress: onInstall }]
        : [
            { label: 'Later', onPress: onLater },
            { label: 'Install', primary: true, onPress: onInstall },
          ];
      break;
    case 'error':
      title = "The update didn't download";
      body = 'Check your internet and try again.';
      buttons = [
        { label: 'Later', onPress: onLater },
        { label: 'Try again', primary: true, onPress: onDownload },
      ];
      break;
    case 'updated':
      title = 'Updated ✓';
      body = `Gebeta Maps is now on version ${updatedTo ?? currentVersion}.`;
      buttons = [{ label: 'OK', primary: true, onPress: onDismissUpdated }];
      break;
  }

  const percent = progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0;

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={required ? () => undefined : onLater}>
      <View className="flex-1 items-center justify-center" style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}>
        <View className="bg-white rounded-2xl p-7 mx-8 w-[85%]" style={DIALOG_MAX_STYLE}>
          <Text className="text-xl font-bold text-gray-800 mb-3">{title}</Text>
          <ScrollView style={{ maxHeight: 280 }}>
            <Text className="text-sm text-gray-500 leading-6">{body}</Text>
          </ScrollView>
          {phase === 'downloading' && (
            <View className="h-2 rounded-full bg-gray-200 mt-5 overflow-hidden">
              <View className="h-2 rounded-full" style={{ width: `${percent}%`, backgroundColor: colors.primary.main }} />
            </View>
          )}
          {buttons.length > 0 && (
            <View className="flex-row mt-6 gap-2">
              {buttons.map((b) => (
                <Button key={b.label} {...b} />
              ))}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}
