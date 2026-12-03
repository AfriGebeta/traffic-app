import React, { useState, useEffect } from 'react';
import { View, Text, TextInput, ScrollView, TouchableOpacity, BackHandler, KeyboardAvoidingView, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import AccidentLightIcon from '../../../../assets/images/accident-light.svg';
import AccidentDarkIcon from '../../../../assets/images/accident-dark.svg';
import BadWeatherLightIcon from '../../../../assets/images/bad-weather-light.svg';
import BadWeatherDarkIcon from '../../../../assets/images/bad-weather-dark.svg';
import BrokenRoadLightIcon from '../../../../assets/images/broken-road-light.svg';
import BrokenRoadDarkIcon from '../../../../assets/images/broken-road-dark.svg';
import ClosureLightIcon from '../../../../assets/images/closure-light.svg';
import ClosureDarkIcon from '../../../../assets/images/closure-dark.svg';
import CrashLightIcon from '../../../../assets/images/crash-light.svg';
import CrashDarkIcon from '../../../../assets/images/crash-dark.svg';

import GatedCommunityLightIcon from '../../../../assets/images/gated-community-light.svg';
import GatedCommunityDarkIcon from '../../../../assets/images/gated-community-dark.svg';
import HazardLightIcon from '../../../../assets/images/hazard-light.svg';
import HazardDarkIcon from '../../../../assets/images/hazard-dark.svg';
import OtherLightIcon from '../../../../assets/images/other-light.svg';
import OtherDarkIcon from '../../../../assets/images/other-dark.svg';
import RadarLightIcon from '../../../../assets/images/radar-light.svg';
import RadarDarkIcon from '../../../../assets/images/radar-dark.svg';
import TrafficJamLightIcon from '../../../../assets/images/traffic-jam-light.svg';
import TrafficJamDarkIcon from '../../../../assets/images/traffic-jam-dark.svg';

import { Button } from '../../../shared/components';
import { useIncidentReport } from '../hooks/useIncidentReport';
import { CONGESTION_LEVELS, CongestionLevel, DEFAULT_CONGESTION_LEVEL } from '../types/incident.types';
import { colors } from '../../../shared/theme/colors';
import { useTheme } from '../../../shared/theme/ThemeContext';
import { FONT_MEDIUM, RADIUS, RADIUS_SM } from '../../campaigns/components/CampaignUi';
import { FieldLabel } from '../../../shared/components/FieldLabel';
import { showToast } from '../../../shared/utils/toast';
import { useTranslation } from '../../../shared/hooks/useTranslation';
import { getIncidentTranslationKey } from '../utils/incidentTranslations';
import { dashboardEventsService } from '../../../shared/services/dashboard-events.service';
import { useLocation } from '../../../shared/contexts/LocationContext';
import { showReportError } from '../../../shared/utils/reportErrors';
import { toReportHeading } from '../../../shared/utils/reportHeading';
import { showCampaignPointsEstimate } from '../../campaigns/utils/pointsPopup';
import { useScoringCampaign } from '../../campaigns/hooks/useScoringCampaign';
import { PhotoPicker, UploadedPhoto } from '../../../shared/components/PhotoPicker';
import { PHOTO_PIN_LIMIT_M, deviceFieldsFromFix, latestPhotoFix, photoPinGap } from '../../../shared/utils/photoFix';
import { askForNotifications } from '../../../shared/services/notificationPermission';
import { maybeAskForReview } from '../../../shared/utils/inAppReview';


type IncidentIcon = React.FC<{ width?: number; height?: number }>;

const INCIDENT_ICON_MAP: Record<string, { light: IncidentIcon; dark: IncidentIcon }> = {
    'ROAD_CLOSURE': { light: ClosureLightIcon, dark: ClosureDarkIcon },
    'ACCIDENT': { light: AccidentLightIcon, dark: AccidentDarkIcon },
    'TRAFFIC_JAM': { light: TrafficJamLightIcon, dark: TrafficJamDarkIcon },
    'BAD_WEATHER': { light: BadWeatherLightIcon, dark: BadWeatherDarkIcon },
    'HAZARD': { light: HazardLightIcon, dark: HazardDarkIcon },
    'CRASH': { light: CrashLightIcon, dark: CrashDarkIcon },
    'GATED_COMMUNITY': { light: GatedCommunityLightIcon, dark: GatedCommunityDarkIcon },
    'BROKEN_ROAD': { light: BrokenRoadLightIcon, dark: BrokenRoadDarkIcon },
    'RADAR': { light: RadarLightIcon, dark: RadarDarkIcon },
    'OTHER': { light: OtherLightIcon, dark: OtherDarkIcon },
};

export default function IncidentReportScreen() {
    const { t } = useTranslation();
    const router = useRouter();
    const params = useLocalSearchParams();
    const { colors: theme, isDark } = useTheme();
    const insets = useSafeAreaInsets();
    const incidentTypeName = params.typeName as string;
    // nav quick report passes the chosen level; the API requires one for traffic jams
    const congestionLevel: CongestionLevel | undefined =
        incidentTypeName === 'TRAFFIC_JAM'
            ? CONGESTION_LEVELS.find((level) => level === params.congestionLevel) ?? DEFAULT_CONGESTION_LEVEL
            : undefined;
    const passedLat = params.lat ? parseFloat(params.lat as string) : null;
    const passedLng = params.lng ? parseFloat(params.lng as string) : null;
    const passedHeading = toReportHeading(params.heading as string | undefined);


    const { selectedLocation, setSelectedLocation } = useLocation();
    const currentLocation = passedLat && passedLng ? { lat: passedLat, lng: passedLng } : null;

    const [pickedLocation, setPickedLocation] = useState<{ lat: number; lng: number } | null>(null);
    const [description, setDescription] = useState('');
    const isOther = incidentTypeName === 'OTHER';
    const [customType, setCustomType] = useState('');
    const customTypeMissing = isOther && customType.trim().length === 0;
    const [direction, setDirection] = useState('');
    const [images, setImages] = useState<UploadedPhoto[]>([]);
    const inCampaign = !!useScoringCampaign('incident');
    const { reportIncident, loading } = useIncidentReport();

    useEffect(() => {
        const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
            router.back();
            return true;
        });

        return () => backHandler.remove();
    }, [router]);

    useFocusEffect(
        React.useCallback(() => {
            if (selectedLocation) {
                setPickedLocation(selectedLocation);
                setSelectedLocation(null);
            }
        }, [selectedLocation, setSelectedLocation])
    );

    // a campaign photo's fix is where the user really is; it beats the location passed in on open
    const photoFix = latestPhotoFix(images);
    const photoLocation = photoFix ? { lat: photoFix.lat, lng: photoFix.lng } : null;
    const location = pickedLocation ?? photoLocation ?? currentLocation;
    const pinGap = inCampaign ? photoPinGap(pickedLocation, photoFix, PHOTO_PIN_LIMIT_M.incident) : null;


    const handleSubmit = async () => {
        if (!location) {
            showToast('Location not available');
            return;
        }

        if (customTypeMissing) {
            showToast(t('other-type-required'));
            return;
        }

        // campaigns only accept incidents with a photo
        if (inCampaign && images.length === 0) {
            showToast(t('campaign-photo-required'));
            return;
        }

        const { incident, error, status, code, additional } = await reportIncident(
            incidentTypeName,
            description.trim() || 'No description provided',
            location,
            direction.trim() || undefined,
            images.map((img) => img.objectName),
            congestionLevel,
            // a map-picked spot isn't where the driver is heading
            pickedLocation ? undefined : passedHeading,
            photoFix ? deviceFieldsFromFix(photoFix) : undefined,
            isOther ? customType.trim() : undefined
        );

        if (incident) {
            console.log('Incident created:', incident);
            dashboardEventsService.contribute();
            showToast(t(incident.merged ? 'report-merged-thanks' : 'incident-reported-successfully'));
            if (!incident.merged) showCampaignPointsEstimate('incident', location, { hasPhoto: images.length > 0 });
            void askForNotifications('contribution');
            void maybeAskForReview('contribution');
            setTimeout(() => {
                router.back();
            }, 500);
        } else {
            showReportError(t, { message: error, status, code, additional });
        }
    };

    const iconName = incidentTypeName ? (incidentTypeName.toLowerCase().replace('_', '-')) : 'other';
    const color = colors.primary.main;
    const iconPair = INCIDENT_ICON_MAP[incidentTypeName];
    const IncidentSvgIcon = iconPair ? (isDark ? iconPair.dark : iconPair.light) : null;

    return (
        <KeyboardAvoidingView
            className="flex-1"
            style={{ backgroundColor: theme.background }}
            behavior="padding"
        >
            <ScrollView
                className="flex-1"
                style={{ backgroundColor: theme.background }}
                contentContainerStyle={{ paddingBottom: insets.bottom + 32, flexGrow: 1 }}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                showsVerticalScrollIndicator={false}
                bounces={false}
                alwaysBounceVertical={false}
            >
                <View className="px-6 pb-6" style={{ paddingTop: insets.top + 16 }}>
                    <View
                        className="w-14 h-14 items-center justify-center mb-3"
                    >
                        {IncidentSvgIcon ? (
                            <IncidentSvgIcon width={44} height={44} />
                        ) : (
                            <Ionicons name="warning" size={32} color={color} />
                        )}
                    </View>

                    <Text className="mb-4" style={{ color: theme.textPrimary, fontSize: 26, lineHeight: 32, letterSpacing: -0.4 }}>
                        {t('report')}: {t(getIncidentTranslationKey(iconName))}
                    </Text>

                    <View className="mb-6 p-4" style={{ borderRadius: RADIUS, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border }}>
                        <View className="flex-row items-center">
                            <Ionicons
                                name={pickedLocation ? 'location' : 'locate'}
                                size={18}
                                color={theme.primary}
                            />
                            <View className="ml-3 flex-1">
                                <Text className="text-sm" style={{ color: theme.textPrimary, fontFamily: FONT_MEDIUM }}>
                                    {pickedLocation ? t('location-selected') : photoLocation ? t('photo-location') : t('current-location')}
                                </Text>
                                <Text className="text-xs mt-0.5" style={{ color: theme.textSecondary, fontVariant: ['tabular-nums'] }}>
                                    {location
                                        ? `${location.lat.toFixed(6)}, ${location.lng.toFixed(6)}`
                                        : t('getting-location')}
                                </Text>
                            </View>
                        </View>

                        {pinGap != null && (
                            <Text className="text-xs mt-3" style={{ color: theme.error }}>
                                {t('photo-pin-too-far', { distance: pinGap, limit: PHOTO_PIN_LIMIT_M.incident })}
                            </Text>
                        )}

                        <View className="mt-3">

                            <TouchableOpacity
                                className="flex-row items-center justify-center"
                                style={{ height: 44, borderRadius: RADIUS_SM, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border }}
                                onPress={() => router.push('/incident-map-picker')}
                                activeOpacity={0.7}
                            >
                                <Ionicons name="map-outline" size={16} color={theme.primary} />
                                <Text className="text-sm ml-2" style={{ color: theme.textPrimary, fontFamily: FONT_MEDIUM }}>
                                    {t('pick-location-on-map')}
                                </Text>
                            </TouchableOpacity>

                            {pickedLocation && (
                                <>
                                    <View className="flex-row items-center justify-center my-2">
                                        <View className="flex-1 h-px" style={{ backgroundColor: theme.border }} />
                                        <Text className="text-xs mx-3" style={{ color: theme.textSecondary }}>{t('or')}</Text>
                                        <View className="flex-1 h-px" style={{ backgroundColor: theme.border }} />
                                    </View>
                                    <TouchableOpacity
                                        className="flex-row items-center justify-center"
                                        style={{ height: 44, borderRadius: RADIUS_SM, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border }}
                                        onPress={() => setPickedLocation(null)}
                                        activeOpacity={0.7}
                                        disabled={!currentLocation}
                                    >
                                        <Ionicons name="locate" size={16} color={theme.primary} />

                                        <Text className="text-sm ml-2" style={{ color: theme.textPrimary, fontFamily: FONT_MEDIUM }}>
                                            {t('use-current-location')}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            )}
                        </View>
                    </View>

                    {isOther && (
                        <>
                            <FieldLabel label={t('other-type-label')} />
                            <TextInput
                                className="mb-5"
                                style={{
                                    borderRadius: RADIUS_SM,
                                    borderWidth: 1,
                                    minHeight: 48,
                                    paddingHorizontal: 14,
                                    fontSize: 15,
                                    backgroundColor: theme.surface,
                                    borderColor: theme.border,
                                    color: theme.textPrimary,
                                }}
                                placeholder={t('other-type-placeholder')}
                                placeholderTextColor={theme.textSecondary}
                                value={customType}
                                onChangeText={setCustomType}
                                maxLength={50}
                                autoFocus
                            />
                        </>
                    )}

                    <FieldLabel label={t('description')} />

                    <TextInput
                        className="min-h-32 mb-1.5"
                        style={{
                            borderRadius: RADIUS_SM,
                            borderWidth: 1,
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            fontSize: 15,
                            backgroundColor: theme.surface,
                            borderColor: theme.border,
                            color: theme.textPrimary,
                            textAlignVertical: 'top',
                        }}
                        placeholder={t('describe-situation')}
                        placeholderTextColor={theme.textSecondary}
                        value={description}
                        onChangeText={setDescription}
                        multiline
                        numberOfLines={6}
                        maxLength={500}
                    />

                    <Text className="text-xs mb-5 text-right" style={{ color: theme.textSecondary, fontVariant: ['tabular-nums'] }}>
                        {description.length}/500 {t('characters')}
                    </Text>

                    <FieldLabel label={t('direction-optional')} />

                    <TextInput
                        className="mb-6"
                        style={{
                            borderRadius: RADIUS_SM,
                            borderWidth: 1,
                            minHeight: 48,
                            paddingHorizontal: 14,
                            fontSize: 15,
                            backgroundColor: theme.surface,
                            borderColor: theme.border,
                            color: theme.textPrimary,
                        }}
                        placeholder={t('north-south')}
                        placeholderTextColor={theme.textSecondary}
                        value={direction}
                        onChangeText={setDirection}
                        maxLength={50}
                    />

                    <FieldLabel label={t('photos')} optional={!inCampaign} />
                    <View className="mb-6">
                        <PhotoPicker photos={images} onChange={setImages} folder="incidents" cameraOnly={inCampaign} requireLocation={inCampaign} />
                    </View>

                    <Button
                        style={{ borderRadius: RADIUS_SM, minHeight: 48, paddingVertical: 12 }}
                        textStyle={{ fontSize: 16, fontWeight: 'normal', fontFamily: FONT_MEDIUM }}
                        title={t('submit-report')}
                        onPress={handleSubmit}
                        disabled={!location || customTypeMissing}
                        loading={loading}
                    />

                    <Button
                        title={t('cancel')}
                        variant="outline"
                        onPress={() => router.back()}
                        // quiet secondary: hairline border instead of the 2px brand outline
                        style={{ marginTop: 10, borderRadius: RADIUS_SM, minHeight: 48, paddingVertical: 12, borderWidth: 1, borderColor: theme.border }}
                        textStyle={{ fontSize: 16, fontWeight: 'normal', fontFamily: FONT_MEDIUM, color: theme.textPrimary }}
                    />
                </View>
            </ScrollView>
        </KeyboardAvoidingView>
    );
}
