import React from 'react';
import { View, Text, TouchableOpacity, Pressable, ScrollView, Image, ActivityIndicator, BackHandler, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, {
    SlideInDown,
    SlideOutDown,
    FadeIn,
    FadeOut,
    Easing,
    useSharedValue,
    useAnimatedStyle,
    withTiming,
    cancelAnimation,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';

import { useTranslation } from '../../../shared/hooks/useTranslation';
import { useTheme } from '../../../shared/theme/ThemeContext';
import { useLayout } from '../../../shared/layout/useLayout';
import { showToast } from '../../../shared/utils/toast';
import { dashboardEventsService } from '../../../shared/services/dashboard-events.service';
import { reportErrorFrom, showReportError } from '../../../shared/utils/reportErrors';
import { ApiError } from '../../../shared/utils/apiErrors';
import { ReportLocation } from '../../../shared/utils/reportHeading';
import { showCampaignPointsEstimate } from '../../campaigns/utils/pointsPopup';
import { useScoringCampaign } from '../../campaigns/hooks/useScoringCampaign';
import { InAppCamera } from '../../../shared/components/InAppCamera';
import { uploadToMinio } from '../../../shared/utils/minio';
import { PhotoFix, deviceFieldsFromFix, gpsLog } from '../../../shared/utils/photoFix';
import { incidentService } from '../../incidents/services/incident.service';
import { getIncidentTranslationKey } from '../../incidents/utils/incidentTranslations';
import { CONGESTION_LEVELS, CongestionLevel, DEFAULT_CONGESTION_LEVEL } from '../../incidents/types/incident.types';
import { ruleService } from '../../rules/services/rule.service';
import { TrafficRuleType } from '../../rules/types/rule.types';
import { RULE_TRANSLATION_MAP, sortRuleTypes, NO_PUNISHMENT_VALUE } from '../../rules/utils/ruleTranslations';
import { INCIDENT_SVG_ICON_MAP } from './incidentIcons';
import { askForNotifications } from '../../../shared/services/notificationPermission';

const AUTO_REPORT_MS = 5000;
const TILE_CIRCLE = 76;
const TRAFFIC_JAM = 'TRAFFIC_JAM';
const OTHER = 'OTHER';

let cachedRuleTypes: TrafficRuleType[] | null = null;

type Tab = 'incidents' | 'rules';

type Selection =
    | { kind: 'incident'; typeName: string }
    | { kind: 'rule'; rule: TrafficRuleType };

interface IncidentPhoto {
    objectName: string;
    fix: PhotoFix | null;
}

interface QuickReportSheetProps {
    incidentTypes: readonly { name: string; icon: string; color: string }[];
    onClose: () => void;
    userLocation: ReportLocation | null;
    onNavigateToReport?: () => void;
    // called after a successful incident report so the map can show it right away
    onIncidentReported?: () => void;
}

export const QuickReportSheet: React.FC<QuickReportSheetProps> = ({
    incidentTypes,
    onClose,
    userLocation,
    onNavigateToReport,
    onIncidentReported,
}) => {
    const { t } = useTranslation();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const { height: windowHeight } = useWindowDimensions();
    const { colors: theme, isDark } = useTheme();
    const { panelPlacement } = useLayout();

    const [tab, setTab] = React.useState<Tab>('incidents');
    const [ruleTypes, setRuleTypes] = React.useState<TrafficRuleType[] | null>(cachedRuleTypes);
    const [selection, setSelection] = React.useState<Selection | null>(null);
    const [reportLocation, setReportLocation] = React.useState<ReportLocation | null>(null);
    const [congestionLevel, setCongestionLevel] = React.useState<CongestionLevel>(DEFAULT_CONGESTION_LEVEL);
    // the auto-report timer closes over the selection, so it reads the level from here
    const congestionLevelRef = React.useRef<CongestionLevel>(DEFAULT_CONGESTION_LEVEL);
    // campaign incidents only score with an in-app photo, so offer the camera right here
    const photoCampaign = !!useScoringCampaign('incident');
    const [cameraOpen, setCameraOpen] = React.useState(false);
    const [uploading, setUploading] = React.useState(false);

    const progress = useSharedValue(0);
    const autoReportTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const submitted = React.useRef(false);

    const circleBg = isDark ? theme.surface : '#F1F2F6';

    React.useEffect(() => {
        let cancelled = false;
        ruleService
            .getRuleTypes()
            .then((types) => {
                cachedRuleTypes = sortRuleTypes(types);
                if (!cancelled) setRuleTypes(cachedRuleTypes);
            })
            .catch((error) => {
                console.error('Failed to load rule types:', error);
                if (!cancelled) setRuleTypes((prev) => prev ?? []);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const stopCountdown = React.useCallback(() => {
        if (autoReportTimer.current) {
            clearTimeout(autoReportTimer.current);
            autoReportTimer.current = null;
        }
        cancelAnimation(progress);
    }, [progress]);

    React.useEffect(() => stopCountdown, [stopCountdown]);

    const backToGrid = React.useCallback(() => {
        stopCountdown();
        setSelection(null);
        setReportLocation(null);
    }, [stopCountdown]);

    const close = React.useCallback(() => {
        stopCountdown();
        // a photo still uploading must not report after the user closed the sheet
        submitted.current = true;
        onClose();
    }, [stopCountdown, onClose]);

    React.useEffect(() => {
        const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
            if (uploading) return true;
            if (selection) backToGrid();
            else close();
            return true;
        });
        return () => backHandler.remove();
    }, [selection, uploading, backToGrid, close]);

    const submit = React.useCallback(
        async (sel: Selection, reportedAt: ReportLocation | null, photo?: IncidentPhoto) => {
            if (submitted.current) return;
            submitted.current = true;
            stopCountdown();
            onClose();

            // the photo's fix is where the driver really saw it; the heading still comes from the drive
            const location = photo?.fix ? { ...reportedAt, lat: photo.fix.lat, lng: photo.fix.lng } : reportedAt;
            if (!location) {
                showToast(t('location-unavailable'));
                return;
            }

            try {
                if (sel.kind === 'incident') {
                    const response = await incidentService.report({
                        lat: location.lat,
                        lng: location.lng,
                        type: sel.typeName,
                        description: 'No description provided',
                        ...(location.heading !== undefined && { heading: location.heading }),
                        ...(sel.typeName === TRAFFIC_JAM && { congestionLevel: congestionLevelRef.current }),
                        ...(photo && { image: [photo.objectName] }),
                        ...(photo?.fix && deviceFieldsFromFix(photo.fix)),
                    });
                    if (response.error) throw new ApiError(response);
                    showToast(t(response.data?.merged ? 'report-merged-thanks' : 'incident-reported-successfully'));
                    // a merge confirms someone else's report, so no new-contribution points
                    if (!response.data?.merged) showCampaignPointsEstimate('incident', location, { hasPhoto: !!photo });
                    void askForNotifications('contribution');
                    onIncidentReported?.();
                } else {
                    const report = await ruleService.reportRule({
                        lat: location.lat,
                        lng: location.lng,
                        typeId: sel.rule.id,
                        punishment: NO_PUNISHMENT_VALUE,
                        ...(location.heading !== undefined && { heading: location.heading }),
                    });
                    showToast(t(report.merged ? 'report-merged-thanks' : 'traffic-rule-report-submitted'));
                    if (!report.merged) showCampaignPointsEstimate('traffic_rule', location);
                    void askForNotifications('contribution');
                }
                dashboardEventsService.contribute();
            } catch (error) {
                console.error('Quick report failed:', error);
                showReportError(t, reportErrorFrom(error));
            }
        },
        [stopCountdown, onClose, onIncidentReported, t]
    );

    const navigateToDetails = React.useCallback((sel: Selection, location: ReportLocation | null) => {
        const lat = location?.lat.toString() ?? '';
        const lng = location?.lng.toString() ?? '';
        const heading = location?.heading?.toString() ?? '';

        onNavigateToReport?.();
        if (sel.kind === 'incident') {
            const params = new URLSearchParams({
                typeName: sel.typeName,
                lat,
                lng,
                refresh: 'true',
                isNavigating: 'true',
                heading,
            });
            if (sel.typeName === TRAFFIC_JAM) params.set('congestionLevel', congestionLevelRef.current);
            router.push(`/incident-report?${params.toString()}`);
        } else {
            const { rule } = sel;
            const translationKeys = RULE_TRANSLATION_MAP[rule.name];
            router.push({
                pathname: '/rules/add',
                params: {
                    typeId: rule.id,
                    typeName: translationKeys ? t(translationKeys.name) : rule.name,
                    typeRawName: rule.name,
                    typeDescription: translationKeys ? t(translationKeys.description) : rule.description,
                    typeImg: rule.img,
                    isNavigating: 'true',
                    lat,
                    lng,
                    heading,
                    fromReportSheet: 'true',
                },
            });
        }
        onClose();
    }, [onNavigateToReport, router, t, onClose]);

    const select = React.useCallback(
        (sel: Selection) => {
            const location = userLocation;
            if (sel.kind === 'incident' && sel.typeName === OTHER) {
                navigateToDetails(sel, location);
                return;
            }
            setSelection(sel);
            setReportLocation(location);
            congestionLevelRef.current = DEFAULT_CONGESTION_LEVEL;
            setCongestionLevel(DEFAULT_CONGESTION_LEVEL);

            progress.value = 0;
            progress.value = withTiming(1, { duration: AUTO_REPORT_MS, easing: Easing.linear });
            autoReportTimer.current = setTimeout(() => {
                autoReportTimer.current = null;
                submit(sel, location);
            }, AUTO_REPORT_MS);
        },
        [userLocation, progress, submit, navigateToDetails]
    );

    const openCamera = React.useCallback(() => {
        stopCountdown();
        setCameraOpen(true);
    }, [stopCountdown]);

    // upload first, then report in one go; on failure the user stays here and can retry or report without it
    const reportWithPhoto = React.useCallback(
        async (uri: string, fix: PhotoFix | null) => {
            if (!selection) return;
            setCameraOpen(false);
            setUploading(true);
            try {
                const objectName = await uploadToMinio(uri, 'incidents');
                gpsLog('quick report photo uploaded', objectName, fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy } : 'no fix');
                await submit(selection, reportLocation, { objectName, fix });
            } catch {
                showToast(`${t('upload-failed')}: ${t('could-not-upload-image')}`);
            } finally {
                setUploading(false);
            }
        },
        [selection, reportLocation, submit, t]
    );

    const pickCongestionLevel = React.useCallback((level: CongestionLevel) => {
        congestionLevelRef.current = level;
        setCongestionLevel(level);
    }, []);

    const openDetails = React.useCallback(() => {
        if (!selection) return;
        stopCountdown();
        navigateToDetails(selection, reportLocation);
    }, [selection, reportLocation, stopCountdown, navigateToDetails]);

    const progressStyle = useAnimatedStyle(() => ({
        width: `${progress.value * 100}%`,
    }));

    const ruleLabel = (rule: TrafficRuleType) => {
        const translationKeys = RULE_TRANSLATION_MAP[rule.name];
        return translationKeys ? t(translationKeys.name) : rule.name;
    };

    const renderIncidentIcon = (typeName: string, size: number, fallback?: { icon: string; color: string }) => {
        const iconPair = INCIDENT_SVG_ICON_MAP[typeName];
        const SvgIcon = iconPair ? (isDark ? iconPair.dark : iconPair.light) : null;
        if (SvgIcon) return <SvgIcon width={size} height={size} />;
        return <Ionicons name={(fallback?.icon ?? 'alert-circle') as any} size={size * 0.6} color={fallback?.color ?? '#F97316'} />;
    };

    const renderRuleIcon = (rule: TrafficRuleType, size: number) => (
        <Image source={{ uri: rule.img }} style={{ width: size, height: size }} resizeMode="contain" />
    );

    const renderTile = (key: string, label: string, icon: React.ReactNode, onPress: () => void, circleColor = circleBg) => (
        <TouchableOpacity key={key} style={styles.tile} onPress={onPress} activeOpacity={0.7}>
            <View style={[styles.circle, { backgroundColor: circleColor }]}>{icon}</View>
            <Text style={[styles.tileLabel, { color: theme.textPrimary }]} numberOfLines={2}>
                {label}
            </Text>
        </TouchableOpacity>
    );

    const ruleCircleBg = isDark ? '#FFFFFF' : circleBg;

    const renderGrid = () => {
        if (tab === 'incidents') {
            return (
                <View style={styles.grid}>
                    {incidentTypes.map((type) =>
                        renderTile(
                            type.name,
                            t(getIncidentTranslationKey(type.name)),
                            renderIncidentIcon(type.name, 52, type),
                            () => select({ kind: 'incident', typeName: type.name })
                        )
                    )}
                </View>
            );
        }

        if (ruleTypes === null) {
            return (
                <View style={styles.loading}>
                    <ActivityIndicator color={theme.primary} />
                </View>
            );
        }

        return (
            <View style={styles.grid}>
                {ruleTypes.map((rule) =>
                    renderTile(rule.id, ruleLabel(rule), renderRuleIcon(rule, 48), () => select({ kind: 'rule', rule }), ruleCircleBg)
                )}
            </View>
        );
    };

    const renderPicker = () => (
        <>
            <View style={styles.header}>
                <Text style={[styles.title, { color: theme.textPrimary }]}>{t('what-do-you-see')}</Text>
                <TouchableOpacity onPress={close} hitSlop={12} activeOpacity={0.7}>
                    <Ionicons name="close" size={28} color={theme.textPrimary} />
                </TouchableOpacity>
            </View>

            <View style={[styles.tabs, { backgroundColor: circleBg }]}>
                {(['incidents', 'rules'] as const).map((key) => {
                    const active = tab === key;
                    return (
                        <TouchableOpacity
                            key={key}
                            style={[styles.tab, active && { backgroundColor: theme.background }]}
                            onPress={() => setTab(key)}
                            activeOpacity={0.8}
                        >
                            <Text style={[styles.tabText, { color: active ? theme.textPrimary : theme.textSecondary }]}>
                                {t(key === 'incidents' ? 'incidents' : 'rules-tab')}
                            </Text>
                        </TouchableOpacity>
                    );
                })}
            </View>

            <ScrollView style={styles.gridScroll} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 8 }}>
                {renderGrid()}
            </ScrollView>
        </>
    );

    const renderCongestionPicker = () => (
        <View style={styles.congestion}>
            <Text style={[styles.congestionTitle, { color: theme.textSecondary }]}>{t('how-bad-is-traffic')}</Text>
            <View style={styles.congestionRow}>
                {CONGESTION_LEVELS.map((level) => {
                    const active = congestionLevel === level;
                    return (
                        <TouchableOpacity
                            key={level}
                            style={[
                                styles.congestionChip,
                                active
                                    ? { backgroundColor: theme.primary, borderColor: theme.primary }
                                    : { backgroundColor: circleBg, borderColor: circleBg },
                            ]}
                            onPress={() => pickCongestionLevel(level)}
                            activeOpacity={0.8}
                        >
                            <Text style={[styles.congestionText, { color: active ? '#FFFFFF' : theme.textPrimary }]}>
                                {t(`congestion-${level}`)}
                            </Text>
                        </TouchableOpacity>
                    );
                })}
            </View>
        </View>
    );

    const renderConfirm = (sel: Selection) => {
        const label = sel.kind === 'incident' ? t(getIncidentTranslationKey(sel.typeName)) : ruleLabel(sel.rule);
        const icon = sel.kind === 'incident' ? renderIncidentIcon(sel.typeName, 52) : renderRuleIcon(sel.rule, 48);

        return (
            <>
                <View style={styles.header}>
                    <Text style={[styles.title, { color: theme.textPrimary }]} numberOfLines={1}>
                        {t('report')}: {label}
                    </Text>
                    <TouchableOpacity onPress={close} hitSlop={12} activeOpacity={0.7}>
                        <Ionicons name="close" size={28} color={theme.textPrimary} />
                    </TouchableOpacity>
                </View>

                <View style={styles.selected}>
                    <View
                        style={[
                            styles.circle,
                            {
                                backgroundColor: sel.kind === 'rule' ? ruleCircleBg : circleBg,
                                borderWidth: 3,
                                borderColor: theme.primary,
                            },
                        ]}
                    >
                        {icon}
                    </View>
                    <View style={[styles.check, { backgroundColor: theme.primary, borderColor: theme.background }]}>
                        <Ionicons name="checkmark" size={14} color="#FFFFFF" />
                    </View>
                </View>

                {sel.kind === 'incident' && sel.typeName === TRAFFIC_JAM && renderCongestionPicker()}

                {photoCampaign && sel.kind === 'incident' && (
                    <>
                        <TouchableOpacity
                            style={[styles.photoButton, { backgroundColor: theme.primary, opacity: uploading ? 0.6 : 1 }]}
                            onPress={openCamera}
                            disabled={uploading}
                            activeOpacity={0.8}
                        >
                            {uploading ? (
                                <ActivityIndicator color="#FFFFFF" />
                            ) : (
                                <Ionicons name="camera" size={24} color="#FFFFFF" />
                            )}
                            <Text style={[styles.buttonText, { color: '#FFFFFF', marginLeft: 10 }]}>
                                {t(uploading ? 'uploading' : 'campaign-report-with-photo')}
                            </Text>
                        </TouchableOpacity>
                        <Text style={[styles.photoHint, { color: theme.textSecondary }]}>{t('campaign-photo-earns-points')}</Text>
                        <View style={[styles.safetyNote, { backgroundColor: isDark ? 'rgba(245,158,11,0.15)' : '#FEF3C7' }]}>
                            <Ionicons name="warning" size={18} color="#D97706" />
                            <Text style={[styles.safetyText, { color: isDark ? '#FCD34D' : '#92400E' }]}>{t('campaign-photo-safety')}</Text>
                        </View>
                    </>
                )}

                <TouchableOpacity onPress={openDetails} style={styles.detailsLink} hitSlop={8} activeOpacity={0.7} disabled={uploading}>
                    <Ionicons name="create-outline" size={18} color={theme.blue} />
                    <Text style={[styles.detailsText, { color: theme.blue }]}>{t('add-details')}</Text>
                </TouchableOpacity>

                <View style={styles.actions} pointerEvents={uploading ? 'none' : 'auto'}>
                    <TouchableOpacity
                        style={[styles.button, { backgroundColor: circleBg }]}
                        onPress={close}
                        activeOpacity={0.8}
                    >
                        <Text style={[styles.buttonText, { color: theme.textPrimary }]}>{t('cancel')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                        style={[styles.button, { backgroundColor: theme.primary, overflow: 'hidden' }]}
                        onPress={() => submit(sel, reportLocation)}
                        activeOpacity={0.8}
                    >
                        <Animated.View style={[styles.progressFill, progressStyle]} />
                        <Text style={[styles.buttonText, { color: '#FFFFFF' }]}>{t('report')}</Text>
                    </TouchableOpacity>
                </View>
            </>
        );
    };

    return (
        <View style={[StyleSheet.absoluteFill, styles.root]} pointerEvents="box-none">
            <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(150)} style={StyleSheet.absoluteFill}>
                <Pressable style={[StyleSheet.absoluteFill, styles.backdrop]} onPress={close} />
            </Animated.View>

            <Animated.View
                entering={SlideInDown.duration(260)}
                exiting={SlideOutDown.duration(200)}
                style={[
                    styles.sheet,
                    {
                        backgroundColor: theme.background,
                        paddingBottom: insets.bottom + 16,
                        maxHeight: windowHeight * 0.85,
                    },
                    // big screens: same column as the trip card instead of full width
                    panelPlacement(),
                ]}
            >
                <View style={styles.handle}>
                    <View style={[styles.handleBar, { backgroundColor: isDark ? theme.border : '#D1D5DB' }]} />
                </View>
                {selection ? renderConfirm(selection) : renderPicker()}
            </Animated.View>

            {/* mounted once an incident is picked so GPS warms up while the driver decides */}
            {photoCampaign && selection?.kind === 'incident' && (
                <InAppCamera visible={cameraOpen} onClose={() => setCameraOpen(false)} onCaptured={reportWithPhoto} requireLocation />
            )}
        </View>
    );
};

const styles = StyleSheet.create({
    root: {
        zIndex: 30,
        elevation: 30,
    },
    backdrop: {
        backgroundColor: 'rgba(0,0,0,0.25)',
    },
    sheet: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 30,
        paddingHorizontal: 16,
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: -2 },
        shadowOpacity: 0.25,
        shadowRadius: 8,
        elevation: 30,
    },
    handle: {
        alignItems: 'center',
        paddingVertical: 10,
    },
    handleBar: {
        width: 48,
        height: 6,
        borderRadius: 3,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 16,
    },
    title: {
        flex: 1,
        fontSize: 24,
        fontWeight: '700',
        marginRight: 12,
    },
    tabs: {
        flexDirection: 'row',
        borderRadius: 14,
        padding: 4,
        marginBottom: 16,
    },
    tab: {
        flex: 1,
        paddingVertical: 10,
        borderRadius: 10,
        alignItems: 'center',
    },
    tabText: {
        fontSize: 15,
        fontWeight: '600',
    },
    gridScroll: {
        flexShrink: 1,
    },
    grid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
    },
    tile: {
        width: '33.333%',
        alignItems: 'center',
        marginBottom: 18,
        paddingHorizontal: 4,
    },
    circle: {
        width: TILE_CIRCLE,
        height: TILE_CIRCLE,
        borderRadius: TILE_CIRCLE / 2,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
    },
    tileLabel: {
        marginTop: 8,
        fontSize: 14,
        fontWeight: '500',
        textAlign: 'center',
    },
    loading: {
        paddingVertical: 48,
        alignItems: 'center',
    },
    selected: {
        alignSelf: 'center',
        marginTop: 4,
    },
    check: {
        position: 'absolute',
        top: 0,
        right: 0,
        width: 24,
        height: 24,
        borderRadius: 12,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    congestion: {
        marginTop: 20,
    },
    congestionTitle: {
        fontSize: 15,
        fontWeight: '600',
        textAlign: 'center',
        marginBottom: 10,
    },
    congestionRow: {
        flexDirection: 'row',
        gap: 10,
    },
    congestionChip: {
        flex: 1,
        height: 44,
        borderRadius: 22,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    congestionText: {
        fontSize: 15,
        fontWeight: '600',
    },
    photoButton: {
        flexDirection: 'row',
        height: 58,
        borderRadius: 29,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 20,
    },
    photoHint: {
        fontSize: 13,
        textAlign: 'center',
        marginTop: 8,
    },
    safetyNote: {
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: 12,
        paddingHorizontal: 12,
        paddingVertical: 10,
        marginTop: 12,
    },
    safetyText: {
        flex: 1,
        marginLeft: 8,
        fontSize: 13,
        fontWeight: '500',
    },
    detailsLink: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'center',
        marginTop: 16,
        marginBottom: 20,
    },
    detailsText: {
        marginLeft: 6,
        fontSize: 15,
        fontWeight: '600',
    },
    actions: {
        flexDirection: 'row',
        gap: 12,
    },
    button: {
        flex: 1,
        height: 54,
        borderRadius: 27,
        alignItems: 'center',
        justifyContent: 'center',
    },
    buttonText: {
        fontSize: 17,
        fontWeight: '700',
    },
    progressFill: {
        position: 'absolute',
        left: 0,
        top: 0,
        bottom: 0,
        backgroundColor: 'rgba(0,0,0,0.18)',
    },
});
