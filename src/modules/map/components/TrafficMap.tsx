import { MapGlassProvider } from '../../../../modules/map-glass';
import React, { useRef, useState, useEffect, useMemo, useCallback } from 'react';
import { View, Text, LogBox, BackHandler, StatusBar, ActivityIndicator } from 'react-native';
import { useLocalSearchParams, useFocusEffect, useRouter } from 'expo-router';
import CustomGebetaMap from '../../../components/GebetaMap';
import type { TrafficMapRef } from '../../../components/GebetaMap';
import { NavigationBar } from './NavigationBar';
import { NavigationOverlay } from './NavigationOverlay';
import { IncidentAlert } from './IncidentAlert';

import { MapOverlay } from './MapOverlay';
import { ExploreResultsSheet } from './ExploreResultsSheet';
import { setShareClientToken } from '../../navigation/services/navigation.service';
import { IncidentReportSheet } from './IncidentReportSheet';
import { ExploreSheet } from '../../explore/components/ExploreSheet';
import { RoutePreview } from '../../navigation/components/RoutePreview';
import { PlaceDetailPreview } from '../../navigation/components/PlaceDetailPreview';
import { ArrivalModal } from '../../navigation/components/ArrivalModal';
import { NavigationOptionsModal } from '../../navigation/components/NavigationOptionsModal';
import { VoiceNavigationModal } from '../../navigation/components/VoiceNavigationModal';
import { useIncidents } from '../../incidents/hooks/useIncidents';
import { useAuthGate } from '../../register/hooks/useAuthGate';
import { useUserLocation } from '../hooks/useUserLocation';
import { useSearch } from '../hooks/useSearch';

import { colors } from '../../../shared/theme/colors';
import { logBreadcrumb } from '../../../shared/utils/crashlytics';
import { getAppConfig } from '../../../shared/config/remoteConfigValues';
import { useNavigation } from '../../navigation/hooks/useNavigation';
import { useVoiceNavigation } from '../../navigation/hooks/useVoiceNavigation';
import { useNavigationTracking } from '../../navigation/hooks/useNavigationTracking';
import { useIncidentAlerts } from '../hooks/useIncidentAlerts';
import { useRuleAlerts } from '../hooks/useRuleAlerts';
import { useMapMarkers } from '../hooks/useMapMarkers';
import { useMapTheme } from '../context/MapThemeContext';
import { useTheme } from '../../../shared/theme/ThemeContext';
import { useRemoteConfig } from '../../../shared/contexts/RemoteConfigContext';
import { useExplore } from '../hooks/useExplore';

import { useMapClick } from '../hooks/useMapClick';
import { showToast } from '../../../shared/utils/toast';
import { useTranslation } from 'react-i18next';
import i18n from '../../../shared/utils/localization/i18n';

import type { GeocodingPlace } from '../../navigation/types/navigation.types';
import { useRulePreferences } from '../../rules/hooks/useRulePreferences';
import { useRouteColor } from '../../preferences/store/routeColorStore';
import type { SharedLocation } from '../../../shared/utils/deepLinking';
import { decodePolyline } from '../../../shared/utils/polyline';
import { decodeTaxiSegmentPaths } from '../../navigation/utils/navigationUtils';
import { exploreService } from '../services/exploreService';
import type { TaxiNavigationResponse } from '../../taxi/types/taxi.types';
import { setNavigationPreviewData } from '../../navigation/services/navigationPreviewCache';
import { dashboardEventsService } from '../../../shared/services/dashboard-events.service';
import { resolvePlaceType } from '../../places/utils/placeTypeMapping';
import { buildPreviewSteps } from '../../navigation/utils/navigationPreviewUtils';
import { toReportHeading } from '../../../shared/utils/reportHeading';
import { CampaignBanner } from '../../campaigns/components/CampaignBanner';
import { loadOfferPins, useOffersState } from '../../places/store/offersMode';
import { pickLabel } from '../../places/services/placeCatalog';
import { featuredOffer } from '../../places/hooks/useBusinessPlace';
import { trackSeen } from '../../../shared/services/engagement.service';
import type { OfferPin, OfferPinIcon } from '../../../components/GebetaMap';

const offerPinIcon = (group?: string | null, kind?: string | null): OfferPinIcon => {
    if (kind === 'atm') return 'atm';
    if (kind === 'car-repair-and-garage' || kind === 'phone-and-computer-repair') return 'repair';
    if (group === 'food-and-drink') return 'restaurant';
    if (group === 'rooms-and-stays') return 'hotel';
    if (group === 'health') return 'hospital';
    if (group === 'finance') return 'bank';
    return 'other';
};

export interface SharedRoute {
    destination: { lat: number; lng: number; name?: string };
    origin?: { lat: number; lng: number; name?: string };
    waypoints: { lat: number; lng: number; name?: string }[];
    mode: 'driving' | 'walking';
    nonce?: string;
    clientToken?: string;
}

interface TrafficMapProps {
    sharedLocation?: SharedLocation | null;
    sharedRoute?: SharedRoute;
    taxiDestination?: { lat: number; lng: number; name: string };
    showTaxiMode?: boolean;
    voiceDestination?: { lat: number; lng: number; name: string };
    // a push asked to open the report sheet; a new value opens it again
    openReport?: string;
}

const SHARED_ROUTE_LOCATION_WAIT_MS = 8000;

const placeFromPoint = (idPrefix: string, point: { lat: number; lng: number; name?: string }): GeocodingPlace => {
    const name = point.name || `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
    return {
        id: `${idPrefix}-${point.lat}-${point.lng}`,
        name,
        display_name: name,
        category: 'destination',
        location: { lat: point.lat, lng: point.lng },
        address: { city: '', country: '', country_code: '' },
        latitude: point.lat,
        longitude: point.lng,
        type: 'destination',
        City: '',
        Country: '',
    };
};

export default function TrafficMap({ sharedLocation, sharedRoute, taxiDestination, showTaxiMode, voiceDestination, openReport }: TrafficMapProps) {
    const mapRef = useRef<TrafficMapRef>(null);
    const searchMarkerRef = useRef<any>(null);
    const processedSharedLocationRef = useRef<SharedLocation | null>(null);
    const processedSharedRouteRef = useRef<string | null>(null);
    const processedVoiceDestRef = useRef<string | null>(null);
    const processedTaxiDestRef = useRef<string | null>(null);
    const processedTaxiRouteRef = useRef<number | null>(null);
    const fittedTaxiRouteRef = useRef<string | null>(null);
    const [voiceNavStarting, setVoiceNavStarting] = useState(false);
    const sharedFlyToTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const router = useRouter();

    const USER_LOCATION_ZOOM = getAppConfig().userLocationZoom;

    const initialMapCenterRef = useRef<[number, number] | null>(null);
    const [showReportOptions, setShowReportOptions] = useState(false);

    useEffect(() => {
        if (openReport) setShowReportOptions(true);
    }, [openReport]);
    const { requireAuthInPlace } = useAuthGate();
    const [incidentReportLocation, setIncidentReportLocation] = useState<{ lat: number; lng: number } | null>(null);
    const [showExploreSheet, setShowExploreSheet] = useState(false);
    const [selectedExploreCategory, setSelectedExploreCategory] = useState<string | null>(null);
    const [clickedLocation, setClickedLocation] = useState<{ lat: number; lng: number } | null>(null);
    const [isNavigationMinimized, setIsNavigationMinimized] = useState(false);
    const [hasUserZoomedOut, setHasUserZoomedOut] = useState(false);
    const [isOnIncidentReportScreen, setIsOnIncidentReportScreen] = useState(false);
    const [isMapLoaded, setIsMapLoaded] = useState(false);
    const [taxiRouteData, setTaxiRouteData] = useState<any>(null);

    const [taxiStations, setTaxiStations] = useState<Array<{ id: number; name: string; lat: number; lng: number; type: 'start' | 'end' | 'intermediate' }> | null>(null);
    const [taxiWalkRoutes, setTaxiWalkRoutes] = useState<Array<{ type: 'origin' | 'transfer' | 'destination'; polyline: string }> | null>(null);
    const [taxiRouteSegments, setTaxiRouteSegments] = useState<Array<{ coordinates: Array<[number, number]>; cost: number; from: string; to: string }> | null>(null);
    const [isFromTaxiSearch, setIsFromTaxiSearch] = useState(false);
    const [showPlaceDetail, setShowPlaceDetail] = useState(false);

    const { t } = useTranslation();
    const routeColor = useRouteColor();
    const params = useLocalSearchParams();
    const { incidents, refetch } = useIncidents();
    const { userLocation, setUserLocation, stopLocationTracking: stopBackgroundTracking, startLocationTracking: startBackgroundTracking } = useUserLocation();
    const [useDefaultMapCenter, setUseDefaultMapCenter] = useState(false);
    const hasUserLocation = userLocation !== null;
    useEffect(() => {
        if (hasUserLocation) return;
        const timer = setTimeout(() => setUseDefaultMapCenter(true), 3000);
        return () => clearTimeout(timer);
    }, [hasUserLocation]);
    const { currentTheme } = useMapTheme();
    const { colors: appTheme } = useTheme();
    const { apiKey } = useRemoteConfig();
    const { isLoading: isExploring, results: exploreResults, searchNearby, clearResults: clearExploreResults } = useExplore();
    const { refetch: refetchRulePreferences } = useRulePreferences();

    const {
        searchQuery,
        setSearchQuery,

        searchResults,
        setSearchResults,
        recentSearches,
        savedPlaces,
        isSearching,
        showSearchContainer,
        setShowSearchContainer,
        showRecentSearches,
        skipSearchRef,
        clearSearch,
        handleSearchFocus,
        handleSearchBlur,
        prepareSearchSelection,

        dismissSearchPanel,
        recordRecentSearch,
        removeRecentSearch,
        clearRecentSearches,
    } = useSearch();

    const {
        selectedDestination,
        setSelectedDestination,
        waypoints,
        setWaypoints,
        isNavigating,
        navigationMode,

        showRoutePreview,
        setShowRoutePreview,
        currentHeading,
        simulateMovement,
        setSimulateMovement,
        currentInstruction,
        nextInstruction,

        maneuverType,
        maneuverDistance,
        nextManeuverType,

        remainingDistance,
        remainingTime,
        totalRouteDistance,
        isOffRoute,
        isRecalculating,
        routeCoordinates,
        showArrivalModal,
        setShowArrivalModal,
        arrivalStage,

        routeGeoJSON,
        routeOrigin,
        setRouteOrigin,
        routeManeuversList,
        routeLegs,
        allRouteOptions,
        selectedRouteIndex,
        alternativeRoutesGeoJSON,
        handleSelectRoute,
        handleNavigate,

        handleStartNavigation,
        handleStopNavigation,
        handleClearRoute,
        simulateOffRoute,
        recalculateRoute,
        currentCosting,
        setCurrentCosting,
        currentSpeed,
    } = useNavigation(mapRef, userLocation, setUserLocation, stopBackgroundTracking, startBackgroundTracking);

    // currentHeading is only live while navigating, and an exact 0 is its initial value
    // (or a zero-length bearing), not a real direction, so leave heading out then
    const reportSheetLocation = useMemo(() => {
        const location = incidentReportLocation ?? userLocation;
        if (!location) return null;
        const hasHeading = navigationMode && currentHeading !== 0;
        return { ...location, heading: hasHeading ? toReportHeading(currentHeading) : undefined };
    }, [incidentReportLocation, userLocation, navigationMode, currentHeading]);

    const [nearbyRules, setNearbyRules] = useState<any[]>([]);

    const fetchRules = React.useCallback(async () => {
        try {
            // console.log('rules: fetchRules called');
            const { ruleService } = await import('../../rules/services/rule.service');
            const rules = await ruleService.getAllReports();
            // console.log('rules: fetched count:', rules.length);
            setNearbyRules(rules);
        } catch (error) {
            // console.log('rules: fetchRules error:', error);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        import('../../rules/services/preferences.service').then(({ rulePreferencesService }) => {
            rulePreferencesService.getPreferences().then((prefs) => {
                if (cancelled) return;
                // console.log('rules: storage read on mount - showonmap:', prefs.showOnMap, 'navigationMode:', navigationMode);
                if (prefs.showOnMap || navigationMode) {
                    fetchRules();
                } else {
                    setNearbyRules([]);
                }
            });
        });
        return () => { cancelled = true; };
    }, [navigationMode, fetchRules]);

    const { activeAlert: activeIncidentAlert, dismissAlert: dismissIncidentAlert } = useIncidentAlerts(userLocation, incidents, navigationMode, routeCoordinates);
    const queryRoadFeatures = React.useCallback(() => mapRef.current?.queryRoadFeatures?.() ?? Promise.resolve([]), []);
    const isWalkingNavigation = navigationMode && currentCosting === 'pedestrian';
    const visibleRules = useMemo(() => (isWalkingNavigation ? [] : nearbyRules), [isWalkingNavigation, nearbyRules]);
    const activeRuleAlert = useRuleAlerts(userLocation, visibleRules, navigationMode && !isWalkingNavigation, routeCoordinates, queryRoadFeatures);
    const { addIncidentMarkers } = useMapMarkers(mapRef, incidents);

    const clearSearchMarker = () => {
        if (searchMarkerRef.current) {
            mapRef.current?.clearMarkers();
            addIncidentMarkers();
            searchMarkerRef.current = null;
        }
    };

    const handleClosePlaceDetail = () => {
        setShowPlaceDetail(false);
        setSelectedDestination(null);
        clearSearchMarker();
    };

    const clearTaxiOverlays = useCallback(() => {
        setTaxiRouteData(null);
        setTaxiStations(null);
        setTaxiWalkRoutes(null);
        setTaxiRouteSegments(null);
    }, []);

    const handleCancelRoutePreview = useCallback(() => {
        setShowRoutePreview(false);
        setShowPlaceDetail(false);
        handleClearRoute();
        setClickedLocation(null);
        clearTaxiOverlays();
        setIsFromTaxiSearch(false);

        if (userLocation) {
            (mapRef.current as any)?.recenterOnce?.({
                center: [userLocation.lng, userLocation.lat],
                zoom: USER_LOCATION_ZOOM,
            });
        } else {
            (mapRef.current as any)?.refreshCamera?.();
        }

        router.setParams({
            taxiDestLat: undefined,
            taxiDestLng: undefined,
            taxiDestName: undefined,
            showTaxiMode: undefined,
        });
    }, [handleClearRoute, setShowRoutePreview, clearTaxiOverlays]);

    const handleContributeFromPlaceDetail = (place: GeocodingPlace) => {
        setShowPlaceDetail(false);

        const resolvedType = resolvePlaceType(place.type, place.category);
        const isCoordinateOnly = (place.type || '').toLowerCase() === 'coordinates';
        const prefillParams: Record<string, string> = {
            prefillLat: String(place.latitude),
            prefillLng: String(place.longitude),
        };

        if (!isCoordinateOnly && place.name) prefillParams.prefillName = place.name;

        if (!resolvedType && !isCoordinateOnly && (place.type || place.category)) {
            prefillParams.prefillCategory = place.type || place.category;
        }

        router.push({
            pathname: resolvedType ? '/places/add' : '/places/contribute',
            params: resolvedType ? { ...prefillParams, type: resolvedType } : prefillParams,
        } as any);
    };

    const handleDirectionsFromPlaceDetail = () => {
        setShowPlaceDetail(false);
        setIsFromTaxiSearch(false);
        setTaxiRouteData(null);
        setRouteOrigin(null);
        if (selectedDestination) {
            handleNavigate(setUserLocation, selectedDestination);
        }
    };

    const handleTaxiFromPlaceDetail = () => {
        setShowPlaceDetail(false);
        setTaxiRouteData(null);
        setIsFromTaxiSearch(true);
        if (selectedDestination) {
            handleNavigate(setUserLocation, selectedDestination);
        }
    };

    const handleOriginChange = (place: GeocodingPlace | null) => {
        setIsFromTaxiSearch(false);
        setTaxiRouteData(null);
        if (selectedDestination) {
            handleNavigate(
                setUserLocation,
                selectedDestination,
                currentCosting === 'pedestrian' ? 'pedestrian' : 'auto',
                waypoints,
                place
            );
        }
    };


    const handleOpenRoutePreview = () => {
        if (!selectedDestination || !routeGeoJSON || routeLegs.length === 0) {
            showToast(t('route-unavailable'));
            return;
        }

        const previewSteps = buildPreviewSteps(routeLegs);
        if (previewSteps.length === 0) {
            showToast(t('route-unavailable'));
            return;
        }

        setNavigationPreviewData({
            routeGeoJSON,
            previewSteps,
            destination: selectedDestination,
            origin: routeOrigin,
            distance: remainingDistance,
            duration: remainingTime,
            waypoints,
        });

        router.push('/navigation/route-preview');
    };

    const handleStartFromPlaceDetail = () => {
        setShowPlaceDetail(false);
        handleStartNavigation(setUserLocation);
    };

    const offersState = useOffersState();
    const offersOn = offersState.on;
    const offerCenterRef = useRef<[number, number] | null>(null);
    const handleOfferRegionChange = useCallback((center: [number, number]) => {
        offerCenterRef.current = center;
        loadOfferPins(center[1], center[0]);
    }, []);
    const hasLocation = !!userLocation;
    useEffect(() => {
        if (!offersOn) {
            offerCenterRef.current = null;
            return;
        }
        const loc = userLocation;
        const center = offerCenterRef.current ?? (loc ? ([loc.lng, loc.lat] as [number, number]) : null);
        if (center) loadOfferPins(center[1], center[0]);
    }, [offersOn, hasLocation]);
    const offersFittedRef = useRef(false);
    useEffect(() => {
        if (!offersOn) {
            offersFittedRef.current = false;
            return;
        }
        const places = offersState.places;
        if (offersFittedRef.current || !offersState.loaded || !places.length) return;
        offersFittedRef.current = true;
        const lngs = places.map((p) => p.lng);
        const lats = places.map((p) => p.lat);
        mapRef.current?.flyTo({
            center: [(Math.min(...lngs) + Math.max(...lngs)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2],
            zoom: 13,
            duration: 1000,
        });
    }, [offersOn, offersState.loaded, offersState.places]);
    const handleOfferPinsVisible = useCallback((pins: OfferPin[]) => pins.forEach((pin) => trackSeen(pin.id, pin.offerId)), []);
    const offerPins: OfferPin[] = useMemo(() => {
        if (!offersOn) return [];
        const lang = i18n.language;
        return offersState.places.map((place) => ({
            id: place.id,
            name: pickLabel(place.name, lang),
            lat: place.lat,
            lng: place.lng,
            offerId: featuredOffer(place.offers)?.id,
            icon: offerPinIcon(place.group, place.kind),
        }));
    }, [offersOn, offersState.places]);

    const handleOfferPinPress = (pin: OfferPin) => {
        handleSelectPlace({
            id: `offer-${pin.id}`,
            name: pin.name,
            display_name: pin.name,
            category: 'business',
            location: { lat: pin.lat, lng: pin.lng },
            address: { country: '', country_code: '' },
            latitude: pin.lat,
            longitude: pin.lng,
            type: 'business',
            City: '',
            Country: '',
            businessId: pin.id,
        } as GeocodingPlace);
        setShowPlaceDetail(true);
    };

    const handleSelectPlace = (place: GeocodingPlace, autoNavigate: boolean = false, saveToRecents: boolean = false, skipPreview: boolean = false) => {
        const queryForRecent = searchQuery.trim() || undefined;

        import('../../navigation/services/searchLog.service').then(({ searchLogService }) => {
            const storedQuery = searchLogService.getAndClearSearchQuery();
            if (storedQuery) {
                searchLogService.trackSearch(storedQuery, {
                    name: place.name,
                    latitude: place.latitude,
                    longitude: place.longitude,
                });
            }
        });

        if (saveToRecents) {
            void recordRecentSearch(place, queryForRecent);
        }

        clearSearchMarker();

        const marker = mapRef.current?.addImageMarker(
            [place.longitude, place.latitude],
            '',
            [40, 40],
            () => { },
            10,
            undefined
        );
        searchMarkerRef.current = marker;

        // clear search result
        dismissSearchPanel();
        setSearchResults([]);

        // clearing old route
        if (showRoutePreview || routeGeoJSON) {
            handleClearRoute();
        }

        setSelectedDestination(place);
        setSearchQuery('');

        setClickedLocation(null);

        //reset taxi search
        setIsFromTaxiSearch(false);
        setRouteOrigin(null);

        if (autoNavigate) {
            setShowPlaceDetail(false);
            if (skipPreview) {
                // destination passed explicitly — no need to wait for state commit
                handleStartNavigation(setUserLocation, place);
            } else {
                setTimeout(() => {
                    handleNavigate(setUserLocation, place);
                }, 300);
            }
        } else {
            setShowPlaceDetail(true);
            setShowRoutePreview(false);
            mapRef.current?.flyTo({
                center: [place.longitude, place.latitude],
                zoom: 15,
                duration: 1000,
            });
        }
    };

    const handleSelectSharedPlace = (place: GeocodingPlace) => {
        if (searchMarkerRef.current) {
            mapRef.current?.clearMarkers();
            addIncidentMarkers();
        }

        const marker = mapRef.current?.addImageMarker(
            [place.longitude, place.latitude],
            '',
            [40, 40],
            () => { },
            10,
            undefined
        );
        searchMarkerRef.current = marker;

        setSelectedDestination(place);
        setClickedLocation(null);

    };
    const { handleMapClick, handleMapLongPress } = useMapClick({
        navigationMode,
        onSelectPlace: handleSelectPlace,
        setSelectedDestination,
        setSearchQuery,
        skipSearchRef,
        setClickedLocation,
    });

    const {
        isRecording,
        isProcessingVoice,
        navigationData: voiceNavigationData,
        options: voiceOptions,
        currentOption: voiceCurrentOption,
        showOptions: showVoiceOptions,
        disambiguationMessage: voiceDisambiguationMessage,
        showVoiceModal,

        transcription: voiceTranscription,
        handleVoicePress,
        handleVoiceStart,
        handleVoiceStop,
        handleCloseVoiceModal,
        handleOptionSelect,
        clearVoiceNavigation,
    } = useVoiceNavigation({
        mapRef,
        userLocation,
        language: 'amh',
        onDestinationFound: (place) => handleSelectPlace(place, true, false, true),
    });

    const handleExploreCategory = async (categoryId: string) => {
        //taxi cateogry-separate
        if (categoryId === 'taxi') {
            router.push('/taxi/search');
            return;
        }

        if (!userLocation) {
            showToast(`${t('location-unavailable')}: ${t('please-wait-for-location')}`);
            return;
        }

        if (selectedExploreCategory === categoryId) {
            setSelectedExploreCategory(null);
            clearExploreResults();
            setSearchResults([]);
            setShowSearchContainer(false);
            return;
        }

        setSelectedExploreCategory(categoryId);
        clearExploreResults();

        try {
            const places = await searchNearby(categoryId, userLocation);

            setSearchResults([]);
            setShowSearchContainer(false);

            if (places.length > 0) {
                const bounds = places.reduce((acc, place) => {
                    return {
                        minLng: Math.min(acc.minLng, place.longitude),
                        maxLng: Math.max(acc.maxLng, place.longitude),
                        minLat: Math.min(acc.minLat, place.latitude),
                        maxLat: Math.max(acc.maxLat, place.latitude),
                    };
                }, {
                    minLng: places[0].longitude,
                    maxLng: places[0].longitude,
                    minLat: places[0].latitude,
                    maxLat: places[0].latitude,
                });

                const centerLng = (bounds.minLng + bounds.maxLng) / 2;
                const centerLat = (bounds.minLat + bounds.maxLat) / 2;

                mapRef.current?.flyTo({
                    center: [centerLng, centerLat],
                    zoom: 13,
                    duration: 1000,
                });
            }
        } catch (error) {
            setSelectedExploreCategory(null);
        }
    };

    const handleCloseExploreResults = useCallback(() => {
        setSelectedExploreCategory(null);
        clearExploreResults();
    }, [clearExploreResults]);

    const showExploreResults = !!selectedExploreCategory
        && !navigationMode
        && !showPlaceDetail
        && !showRoutePreview
        && !showSearchContainer;

    useEffect(() => {
        if (!showExploreResults) return;

        const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
            if (showReportOptions || isOnIncidentReportScreen) {
                return false;
            }
            handleCloseExploreResults();
            return true;
        });

        return () => backHandler.remove();
    }, [showExploreResults, showReportOptions, isOnIncidentReportScreen, handleCloseExploreResults]);

    useEffect(() => {
        LogBox.ignoreLogs(['MapLibre error', 'Failed to load sprite']);
    }, []);


    useEffect(() => {
        if (params.refresh === 'true') {
            refetch();
        }
    }, [params.refresh, refetch]);

    useFocusEffect(
        React.useCallback(() => {
            // console.log('rules: useFocusEffect fired');
            refetch();
            import('../../rules/services/preferences.service').then(({ rulePreferencesService }) => {
                rulePreferencesService.getPreferences().then((prefs) => {
                    // console.log('rules: useFocusEffect direct storage read - show on map:', prefs.showOnMap);
                    if (prefs.showOnMap || navigationMode) {
                        fetchRules();
                    } else {
                        setNearbyRules([]);
                    }
                });
            });
            setIsOnIncidentReportScreen(false);
        }, [navigationMode, fetchRules])
    );

    const handleMapLoaded = () => {
        logBreadcrumb('map: loaded');
        setIsMapLoaded(true);
        setTimeout(() => {
            addIncidentMarkers();
        }, 1000);
    };

    useEffect(() => {
        if (isMapLoaded) return;
        const timer = setTimeout(() => setIsMapLoaded(true), 2500);
        return () => clearTimeout(timer);
    }, [isMapLoaded]);

    const handleLocationPress = () => {
        if (!userLocation) {
            return;
        }

        if (!mapRef.current) {
            return;
        }

        (mapRef.current as any).recenterOnce({
            center: [userLocation.lng, userLocation.lat],
            zoom: USER_LOCATION_ZOOM,
            duration: 800,
        });
    };

    const handleRecenter = () => {
        if (!mapRef.current) return;

        (mapRef.current as any).recenterNavigation?.();
        setHasUserZoomedOut(false);
    };

    useNavigationTracking({
        isNavigating: navigationMode,
        userLocation,
    });

    useEffect(() => {
        if (sharedLocation && mapRef.current && isMapLoaded) {

            if (processedSharedLocationRef.current === sharedLocation) {
                return;
            }
            processedSharedLocationRef.current = sharedLocation;

            const fallbackName =
                sharedLocation.name ||
                `${sharedLocation.lat.toFixed(5)}, ${sharedLocation.lng.toFixed(5)}`;

            const place: GeocodingPlace = {
                id: `shared-${sharedLocation.lat}-${sharedLocation.lng}`,
                name: fallbackName,
                display_name: fallbackName,
                category: sharedLocation.type || 'location',
                location: {
                    lat: sharedLocation.lat,
                    lng: sharedLocation.lng,
                },
                address: {
                    city: sharedLocation.city,
                    country: sharedLocation.country || '',
                    country_code: '',
                },
                latitude: sharedLocation.lat,
                longitude: sharedLocation.lng,
                type: sharedLocation.type || 'location',
                City: sharedLocation.city || '',
                Country: sharedLocation.country || '',
                ...(sharedLocation.businessId && { businessId: sharedLocation.businessId }),
            };


            handleSelectSharedPlace(place);
            setShowPlaceDetail(true);

            if (!sharedLocation.name) {
                const target = sharedLocation;
                const isStale = () => processedSharedLocationRef.current !== target;

                (async () => {
                    try {
                        const resolved = await Promise.race([
                            exploreService.reverseGeocode(target.lat, target.lng),
                            new Promise<null>((resolve) => setTimeout(() => resolve(null), 800)),
                        ]);

                        if (resolved?.name) {
                            if (isStale()) return;
                            handleSelectSharedPlace({
                                ...resolved,
                                id: place.id,
                            });
                            return;
                        }
                    } catch (error) {
                        console.log('shared location reverse geocode failed:', error);
                    }

                    const lang = i18n.language === 'am' ? 'AM' : 'EN';
                    const address = await exploreService.requestAddress(target.lat, target.lng, lang);
                    if (!address || isStale()) return;
                    if (!address.district && !address.city) return;

                    handleSelectSharedPlace({
                        ...place,
                        name: address.district || address.city,
                        address: {
                            city: address.city || '',
                            country: address.country || '',
                            country_code: '',
                        },
                        type: 'coordinates',
                        City: address.city || '',
                        Country: address.country || '',
                        District: address.district || '',
                    });
                })();
            }

            if (sharedFlyToTimer.current) {
                clearTimeout(sharedFlyToTimer.current);
            }
            let attempts = 0;
            const flyToShared = () => {
                mapRef.current?.flyTo({
                    center: [place.longitude, place.latitude],
                    zoom: 15,
                    duration: attempts === 0 ? 1200 : 500,
                });
                attempts += 1;
                if (attempts < 5) {
                    sharedFlyToTimer.current = setTimeout(flyToShared, 600);
                }
            };
            sharedFlyToTimer.current = setTimeout(flyToShared, 100);
        }
    }, [sharedLocation, isMapLoaded]);

    useEffect(() => {

        if (taxiDestination && userLocation) {
            const globalTaxiRoute = (globalThis as any).__taxiRouteData;

            const key = `${taxiDestination.lat},${taxiDestination.lng}`;
            const isFreshPayload = !!globalTaxiRoute?.timestamp
                && globalTaxiRoute.timestamp !== processedTaxiRouteRef.current;

            if (!isFreshPayload && processedTaxiDestRef.current === key) return;

            processedTaxiDestRef.current = key;
            if (isFreshPayload) processedTaxiRouteRef.current = globalTaxiRoute.timestamp;

            const place: GeocodingPlace = {
                id: `taxi-dest-${taxiDestination.lat}-${taxiDestination.lng}`,
                name: taxiDestination.name,
                display_name: taxiDestination.name,
                category: 'destination',
                location: {
                    lat: taxiDestination.lat,
                    lng: taxiDestination.lng,
                },
                address: {
                    city: '',
                    country: '',
                    country_code: '',
                },
                latitude: taxiDestination.lat,
                longitude: taxiDestination.lng,
                type: 'destination',
                City: '',
                Country: '',
            };

            setSelectedDestination(place);
            setIsFromTaxiSearch(true);

            if (globalTaxiRoute && globalTaxiRoute.timestamp) {
                setRouteOrigin(globalTaxiRoute.customOrigin ?? null);
                setTaxiRouteData(globalTaxiRoute);
                setShowRoutePreview(true);
                delete (globalThis as any).__taxiRouteData;
            } else {
                setRouteOrigin(null);
                setTimeout(() => {
                    handleNavigate(setUserLocation, place);
                }, 100);
            }
        }
    }, [taxiDestination, userLocation]);

    useEffect(() => {
        if (!voiceDestination || !userLocation) return;

        const key = `${voiceDestination.lat},${voiceDestination.lng}`;
        if (processedVoiceDestRef.current === key) return;
        processedVoiceDestRef.current = key;

        const place: GeocodingPlace = {
            id: `voice-dest-${voiceDestination.lat}-${voiceDestination.lng}`,
            name: voiceDestination.name,
            display_name: voiceDestination.name,
            category: 'destination',
            location: { lat: voiceDestination.lat, lng: voiceDestination.lng },
            address: { city: '', country: '', country_code: '' },
            latitude: voiceDestination.lat,
            longitude: voiceDestination.lng,
            type: 'destination',
            City: '',
            Country: '',
        };

        handleSelectPlace(place, true, false, true);
    }, [voiceDestination, userLocation]);

    const sharedRouteKey = sharedRoute
        ? `${sharedRoute.destination.lat},${sharedRoute.destination.lng}|${sharedRoute.origin ? `${sharedRoute.origin.lat},${sharedRoute.origin.lng}` : 'me'}|${sharedRoute.waypoints.map((p) => `${p.lat},${p.lng}`).join(';')}|${sharedRoute.mode}|${sharedRoute.nonce ?? ''}`
        : null;

    useEffect(() => {
        if (!sharedRoute || !sharedRouteKey || !isMapLoaded) return;
        if (processedSharedRouteRef.current === sharedRouteKey) return;
        // destination-only routes start from the opener's location; wait for a fix
        if (!sharedRoute.origin && !userLocation) return;
        processedSharedRouteRef.current = sharedRouteKey;

        const destination = placeFromPoint('shared-route-dest', sharedRoute.destination);
        const origin = sharedRoute.origin ? placeFromPoint('shared-route-origin', sharedRoute.origin) : null;
        const stops = sharedRoute.waypoints.map((point, index) => placeFromPoint(`shared-route-stop-${index}`, point));
        const costing = sharedRoute.mode === 'walking' ? 'pedestrian' : 'auto';

        clearSearchMarker();
        searchMarkerRef.current = mapRef.current?.addImageMarker(
            [destination.longitude, destination.latitude],
            '',
            [40, 40],
            () => { },
            10,
            undefined
        );

        if (showRoutePreview || routeGeoJSON) {
            handleClearRoute();
        }

        dismissSearchPanel();
        setShowPlaceDetail(false);
        setIsFromTaxiSearch(false);
        setTaxiRouteData(null);
        setWaypoints(stops);
        setSelectedDestination(destination);
        setCurrentCosting(costing);
        setShareClientToken(sharedRoute.clientToken);
        handleNavigate(setUserLocation, destination, costing, stops, origin);
    }, [sharedRouteKey, isMapLoaded, userLocation]);

    // no location permission/fix for a destination-only route: show the destination as a pin instead
    useEffect(() => {
        if (!sharedRoute || !sharedRouteKey || !isMapLoaded) return;
        if (sharedRoute.origin || userLocation) return;

        const timer = setTimeout(() => {
            if (processedSharedRouteRef.current === sharedRouteKey) return;
            processedSharedRouteRef.current = sharedRouteKey;
            handleSelectSharedPlace(placeFromPoint('shared-route-dest', sharedRoute.destination));
            setShowPlaceDetail(true);
            mapRef.current?.flyTo({
                center: [sharedRoute.destination.lng, sharedRoute.destination.lat],
                zoom: 15,
                duration: 1000,
            });
            showToast(t('route-unavailable'));
        }, SHARED_ROUTE_LOCATION_WAIT_MS);

        return () => clearTimeout(timer);
    }, [sharedRouteKey, isMapLoaded, !!userLocation]);

    useFocusEffect(
        React.useCallback(() => {
            if ((globalThis as any).__voiceRoutePrefetch) {
                setVoiceNavStarting(true);
            }
        }, [])
    );

    useEffect(() => {
        if (navigationMode) setVoiceNavStarting(false);
    }, [navigationMode]);

    // same rebuild after navigation ends: the nav camera leaves the same stuck state behind
    const wasNavigatingRef = useRef(false);
    useEffect(() => {
        if (navigationMode) {
            wasNavigatingRef.current = true;
            return;
        }
        if (!wasNavigatingRef.current) return;
        wasNavigatingRef.current = false;
        if (userLocation) {
            (mapRef.current as any)?.recenterOnce?.({
                center: [userLocation.lng, userLocation.lat],
                zoom: USER_LOCATION_ZOOM,
            });
            requestAnimationFrame(() => {
                mapRef.current?.flyTo({
                    center: [userLocation.lng, userLocation.lat],
                    zoom: USER_LOCATION_ZOOM,
                    pitch: 0,
                    heading: 0,
                    duration: 400,
                } as any);
            });
        } else {
            (mapRef.current as any)?.refreshCamera?.();
        }
    }, [navigationMode]);


    useEffect(() => {
        if (!voiceNavStarting) return;
        const timer = setTimeout(() => setVoiceNavStarting(false), 15000);
        return () => clearTimeout(timer);
    }, [voiceNavStarting]);

    useEffect(() => {
        if (!taxiRouteData) {
            setTaxiStations(null);
            setTaxiWalkRoutes(null);
            setTaxiRouteSegments(null);
            return;
        }

        if (!taxiRouteData.startNode || !taxiRouteData.endNode || !taxiRouteData.origin || !taxiRouteData.destination) {
            setTaxiStations(null);
            setTaxiWalkRoutes(null);
            setTaxiRouteSegments(null);
            return;
        }

        let cancelled = false;

        const fetchIntermediateNodes = async () => {
            const stations: Array<{ id: number; name: string; lat: number; lng: number; type: 'start' | 'end' | 'intermediate' }> = [
                {
                    id: taxiRouteData.startNode.id,
                    name: taxiRouteData.startNode.name,
                    lat: taxiRouteData.startNode.lat,
                    lng: taxiRouteData.startNode.lng,
                    type: 'start'
                }
            ];

            if (taxiRouteData.path && taxiRouteData.path.length > 2) {
                const intermediateIds = taxiRouteData.path.slice(1, -1);

                try {
                    const { taxiService } = await import('../../taxi/services/taxi.service');
                    const allNodes = await taxiService.getAllNodes();

                    const intermediateNodes = allNodes.filter((node: any) =>
                        intermediateIds.includes(node.id)
                    );

                    intermediateIds.forEach((id: number) => {
                        const node = intermediateNodes.find((n: any) => n.id === id);
                        if (node) {
                            stations.push({
                                id: node.id,
                                name: node.name,
                                lat: node.lat,
                                lng: node.lng,
                                type: 'intermediate'
                            });
                        }
                    });
                } catch (error) {
                    console.error('taxi route: Error fetching intermediate nodes:', error);
                }
            }

            stations.push({
                id: taxiRouteData.endNode.id,
                name: taxiRouteData.endNode.name,
                lat: taxiRouteData.endNode.lat,
                lng: taxiRouteData.endNode.lng,
                type: 'end'
            });

            if (cancelled) return;
            setTaxiStations(stations);
        };

        fetchIntermediateNodes();

        const fetchTransferWalks = async () => {
            const walkRoutes: Array<{
                type: 'origin' | 'transfer' | 'destination';
                polyline: string;
                coordinates?: Array<[number, number]>;
            }> = [];

            if (taxiRouteData.segments && taxiRouteData.segments.length > 0) {
                const paths = decodeTaxiSegmentPaths(taxiRouteData.segments);

                taxiRouteData.segments.forEach((segment: any, index: number) => {
                    if (segment.type === 'walk' || segment.mode === 'pedestrian') {
                        const type = index === 0 ? 'origin' :
                            index === taxiRouteData.segments.length - 1 ? 'destination' :
                                'transfer';
                        const coordinates = paths[index].map(
                            ([lat, lng]: [number, number]) => [lng, lat] as [number, number]
                        );
                        if (coordinates.length < 2) return;
                        walkRoutes.push({ type, polyline: segment.polyline ?? '', coordinates });
                    }
                });
            } else {
                const originShape = taxiRouteData.originWalkRoute?.trip.legs[0]?.shape;
                if (originShape) {
                    walkRoutes.push({ type: 'origin', polyline: originShape });
                }

                if (taxiRouteData.path && taxiRouteData.path.length > 2) {
                    try {
                        const { taxiService } = await import('../../taxi/services/taxi.service');
                        const allEdges = await taxiService.getAllEdges();

                        for (let i = 0; i < taxiRouteData.path.length - 1; i++) {
                            const startNodeId = taxiRouteData.path[i];
                            const endNodeId = taxiRouteData.path[i + 1];

                            const edge = allEdges.find(
                                (e: any) => e.start_node_id === startNodeId && e.end_node_id === endNodeId
                            );

                            if (edge && edge.connection === 'walk') {
                                const allNodes = await taxiService.getAllNodes();
                                const startNode = allNodes.find((n: any) => n.id === startNodeId);
                                const endNode = allNodes.find((n: any) => n.id === endNodeId);

                                if (startNode && endNode) {
                                    const { navigationService } = await import('../../navigation/services/navigation.service');
                                    const walkRoute = await navigationService.getNavigation({
                                        origin: [startNode.lat, startNode.lng],
                                        destination: [endNode.lat, endNode.lng],
                                        skipClientToken: true,
                                    });

                                    if (walkRoute?.data?.trip?.legs?.[0]?.shape) {
                                        walkRoutes.push({
                                            type: 'transfer',
                                            polyline: walkRoute.data.trip.legs[0].shape
                                        });
                                    }
                                }
                            }
                        }
                    } catch (error) {
                        console.error('taxi route: Error fetching transfer walks:', error);
                    }
                }

                const destShape = taxiRouteData.destinationWalkRoute?.trip.legs[0]?.shape;
                if (destShape) {
                    walkRoutes.push({ type: 'destination', polyline: destShape });
                }
            }

            if (cancelled) return;
            setTaxiWalkRoutes(walkRoutes);
        };

        fetchTransferWalks();


        const fetchTaxiDrivingRoute = async () => {
            const taxiLegs = (taxiRouteData.segments ?? []).filter(
                (seg: any) => seg.type === 'taxi' || seg.mode === 'auto'
            );

            if (taxiLegs.length > 0) {
                const paths = decodeTaxiSegmentPaths(taxiRouteData.segments);
                const legs = taxiRouteData.segments
                    .map((seg: any, idx: number) => ({ seg, path: paths[idx] }))
                    .filter(({ seg }: any) => seg.type === 'taxi' || seg.mode === 'auto')
                    .map(({ seg, path }: any) => ({
                        coordinates: path.map(([lat, lng]: [number, number]) => [lng, lat] as [number, number]),
                        cost: seg.fare ?? 0,
                        from: seg.fromNode?.name ?? taxiRouteData.startNode.name,
                        to: seg.toNode?.name ?? taxiRouteData.endNode.name,
                    }))
                    .filter((leg: any) => leg.coordinates.length >= 2);

                if (legs.length > 0) {
                    if (cancelled) return;
                    setTaxiRouteSegments(legs);
                    return;
                }
            }

            try {
                const { navigationService } = await import('../../navigation/services/navigation.service');
                const routeData = await navigationService.getNavigation({
                    origin: [taxiRouteData.startNode.lat, taxiRouteData.startNode.lng],
                    destination: [taxiRouteData.endNode.lat, taxiRouteData.endNode.lng],
                    skipClientToken: true,
                });

                if (cancelled) return;
                if (routeData?.data?.trip?.legs?.[0]?.shape) {
                    const decodedCoords = decodePolyline(routeData.data.trip.legs[0].shape, 6);
                    const mapCoords: [number, number][] = decodedCoords.map(([lat, lng]) => [lng, lat] as [number, number]);
                    setTaxiRouteSegments([{
                        coordinates: mapCoords,
                        cost: taxiRouteData.summary.estimatedFare,
                        from: taxiRouteData.startNode.name,
                        to: taxiRouteData.endNode.name
                    }]);
                } else {
                    if (taxiRouteData.startNode && taxiRouteData.endNode && taxiRouteData.summary) {
                        setTaxiRouteSegments([{
                            coordinates: [
                                [taxiRouteData.startNode.lng, taxiRouteData.startNode.lat],
                                [taxiRouteData.endNode.lng, taxiRouteData.endNode.lat],
                            ],
                            cost: taxiRouteData.summary.estimatedFare,
                            from: taxiRouteData.startNode.name,
                            to: taxiRouteData.endNode.name
                        }]);
                    }
                }
            } catch (error) {
                // console.error('taxi route Error fetching driving route:', error);
                if (cancelled) return;
                if (taxiRouteData.startNode && taxiRouteData.endNode && taxiRouteData.summary) {
                    setTaxiRouteSegments([{
                        coordinates: [
                            [taxiRouteData.startNode.lng, taxiRouteData.startNode.lat],
                            [taxiRouteData.endNode.lng, taxiRouteData.endNode.lat],
                        ],
                        cost: taxiRouteData.summary.estimatedFare,
                        from: taxiRouteData.startNode.name,
                        to: taxiRouteData.endNode.name
                    }]);
                }
            }
        };

        fetchTaxiDrivingRoute();

        const routeKey = [
            taxiRouteData.startNode.id,
            taxiRouteData.endNode.id,
            taxiRouteData.destination.lat,
            taxiRouteData.destination.lng,
        ].join(',');

        if (mapRef.current && isMapLoaded && fittedTaxiRouteRef.current !== routeKey) {
            fittedTaxiRouteRef.current = routeKey;

            const taxiFitCoords: [number, number][] = [
                [taxiRouteData.origin.lng, taxiRouteData.origin.lat],
                [taxiRouteData.startNode.lng, taxiRouteData.startNode.lat],
                [taxiRouteData.endNode.lng, taxiRouteData.endNode.lat],
                [taxiRouteData.destination.lng, taxiRouteData.destination.lat],
            ];

            setTimeout(() => {
                mapRef.current?.fitBounds?.({
                    coords: taxiFitCoords,
                    padding: { top: 210, right: 72, bottom: 270, left: 72 },
                    duration: 1000,
                });
            }, 100);
        }

        return () => { cancelled = true; };
    }, [taxiRouteData, isMapLoaded]);

    useEffect(() => {
        if (showRoutePreview) return;
        setTaxiRouteData(null);
        setIsFromTaxiSearch(false);
    }, [showRoutePreview]);

    useEffect(() => {
        if (navigationMode) return;
        if (!showRoutePreview && !showPlaceDetail) return;

        const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
            if (showReportOptions || isOnIncidentReportScreen) {
                return false;
            }
            if (showRoutePreview) {
                handleCancelRoutePreview();
            } else {
                handleClosePlaceDetail();
            }
            return true;
        });

        return () => backHandler.remove();
    }, [navigationMode, showRoutePreview, showPlaceDetail, showReportOptions, isOnIncidentReportScreen, handleCancelRoutePreview]);

    useEffect(() => {
        if (!navigationMode) return;

        const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
            if (showReportOptions || isOnIncidentReportScreen) {
                return false;
            }
            handleStopNavigation();
            return true;
        });

        return () => backHandler.remove();
    }, [navigationMode, handleStopNavigation, showReportOptions, isOnIncidentReportScreen]);

    if (userLocation) {
        if (!initialMapCenterRef.current || !isMapLoaded) {
            initialMapCenterRef.current = [userLocation.lng, userLocation.lat];
        }
    }

    const mapCenter: [number, number] | undefined = sharedLocation
        ? [sharedLocation.lng, sharedLocation.lat]
        : initialMapCenterRef.current
            ?? (useDefaultMapCenter ? [getAppConfig().defaultMapCenterLng, getAppConfig().defaultMapCenterLat] : undefined);

    const showAlternativeRoutes = !isNavigationMinimized && !taxiRouteData && !navigationMode && allRouteOptions.length > 1;

    const routeTimeLabels = useMemo(() => {
        if (!showAlternativeRoutes) return undefined;

        const selected = allRouteOptions[selectedRouteIndex];
        if (!selected) return undefined;

        const formatMinutes = (seconds: number) => Math.max(1, Math.floor(seconds / 60));

        const midpointOf = (coords: [number, number][]): [number, number] | null => {
            if (!coords || coords.length === 0) return null;
            return coords[Math.floor(coords.length / 2)];
        };

        const labels: Array<{ coordinate: [number, number]; label: string; isPrimary: boolean; altIndex?: number }> = [];
        let altIndex = 0;

        const selectedMidpoint = midpointOf(selected.coordinates);
        if (selectedMidpoint) {
            labels.push({
                coordinate: selectedMidpoint,
                label: `${formatMinutes(selected.duration)} min`,
                isPrimary: true,
            });
        }

        allRouteOptions.forEach((option, index) => {
            if (index === selectedRouteIndex) return;

            const midpoint = midpointOf(option.coordinates);
            if (!midpoint) return;

            const deltaSeconds = option.duration - selected.duration;
            const deltaMinutes = Math.round(Math.abs(deltaSeconds) / 60);

            const label = deltaMinutes === 0
                ? 'Same time'
                : `${deltaMinutes} min ${deltaSeconds > 0 ? 'slower' : 'faster'}`;

            labels.push({ coordinate: midpoint, label, isPrimary: false, altIndex });
            altIndex += 1;
        });

        return labels;
    }, [showAlternativeRoutes, allRouteOptions, selectedRouteIndex]);

    const handleAlternativeRoutePress = useCallback((altIndex: number) => {
        const routeIndex = allRouteOptions.map((_, i) => i).filter((i) => i !== selectedRouteIndex)[altIndex];
        if (routeIndex == null) return;
        handleSelectRoute(routeIndex);
    }, [allRouteOptions, selectedRouteIndex, handleSelectRoute]);

    return (
        <MapGlassProvider>
        <View className="flex-1">
            <StatusBar barStyle="dark-content" backgroundColor="#ffffff" translucent={false} />
            <CustomGebetaMap
                ref={mapRef}
                apiKey={apiKey!}
                mapStyleUrl={
                    !currentTheme.styleJson && currentTheme.styleUrl
                        ? `${currentTheme.styleUrl}?apiKey=${apiKey}`
                        : undefined
                }
                mapStyleJson={currentTheme.styleJson}
                center={mapCenter}
                zoom={USER_LOCATION_ZOOM}
                onMapClick={handleMapClick}
                onMapLongPress={handleMapLongPress}
                onMapLoaded={handleMapLoaded}
                routeGeoJSON={isNavigationMinimized ? undefined : (taxiRouteData ? undefined : routeGeoJSON)}
                maneuvers={isNavigationMinimized || taxiRouteData ? undefined : routeManeuversList}
                alternativeRoutesGeoJSON={
                    !isNavigationMinimized && !taxiRouteData && alternativeRoutesGeoJSON.length > 0
                        ? alternativeRoutesGeoJSON
                        : undefined
                }
                routeTimeLabels={routeTimeLabels}
                onAlternativeRoutePress={showAlternativeRoutes ? handleAlternativeRoutePress : undefined}
                routeStyle={{
                    color: navigationMode
                        ? '#3B82F6'
                        : routeColor.main,
                    width: 5,
                    opacity: 0.8,
                    isDotted: currentCosting === 'pedestrian',
                }}
                isNavigating={navigationMode && !isNavigationMinimized}
                userLocation={userLocation}
                selectedDestination={selectedDestination}
                onUserInteraction={() => {
                    setHasUserZoomedOut(true);
                }}

                userHeading={currentHeading}
                showUserLocationMarker={!routeOrigin}
                onUserLocationUpdate={(loc) => {
                    if (
                        !userLocation ||
                        Math.abs(userLocation.lat - loc.lat) > 0.00005 ||
                        Math.abs(userLocation.lng - loc.lng) > 0.00005
                    ) {
                        setUserLocation(loc);
                    }
                }}
                routeOrigin={routeOrigin ? {
                    latitude: routeOrigin.latitude,
                    longitude: routeOrigin.longitude,
                    name: routeOrigin.name,
                } : null}
                incidents={incidents}
                rules={visibleRules}
                clickedLocation={clickedLocation}
                explorePlaces={exploreResults}
                exploreCategory={selectedExploreCategory}
                onExplorePlacePress={(place) => handleSelectPlace(place)}
                offerPins={offerPins.length ? offerPins : undefined}
                onOfferPinPress={handleOfferPinPress}
                onOfferPinsVisible={handleOfferPinsVisible}
                onRegionCenterChange={offersOn ? handleOfferRegionChange : undefined}
                taxiStations={taxiStations || undefined}
                taxiWalkRoutes={taxiWalkRoutes || undefined}
                taxiRouteSegments={taxiRouteSegments || undefined}
                waypointMarkers={waypoints.length > 0 ? waypoints.map(wp => ({ latitude: wp.latitude, longitude: wp.longitude, name: wp.name })) : undefined}
                externalCameraControl={!navigationMode}
                isHomeMap
            />

            {/* alert sits at zIndex 10000; hide it so it can't cover the report sheet */}
            {activeIncidentAlert && !showReportOptions && (
                <IncidentAlert
                    incidentId={activeIncidentAlert.incidentId}
                    incidentName={activeIncidentAlert.incidentName}
                    distance={activeIncidentAlert.distance}
                    distanceKm={activeIncidentAlert.distanceKm}
                    incidentType={activeIncidentAlert.incidentType}
                    isOwnReport={activeIncidentAlert.isOwnReport}
                    voterLocation={userLocation}
                    onDismiss={dismissIncidentAlert}
                />
            )}

            {navigationMode && selectedDestination && !isNavigationMinimized && (
                <>
                    <NavigationBar
                        destination={selectedDestination}
                        onStop={handleStopNavigation}
                        onMinimize={() => setIsNavigationMinimized(true)}
                        simulateMovement={simulateMovement}
                        userLocation={userLocation}
                        currentInstruction={currentInstruction}
                        nextInstruction={nextInstruction}
                        maneuverType={maneuverType}
                        maneuverDistance={maneuverDistance}
                        nextManeuverType={nextManeuverType}
                        remainingDistance={remainingDistance}
                        remainingTime={remainingTime}
                    />
                    <NavigationOverlay
                        remainingTime={remainingTime}
                        remainingDistance={remainingDistance}
                        totalRouteDistance={totalRouteDistance}
                        destination={selectedDestination.name}
                        destinationCoords={{ lat: selectedDestination.latitude, lng: selectedDestination.longitude }}
                        onReportPress={() => void requireAuthInPlace(() => setShowReportOptions(true))}
                        onExitPress={handleStopNavigation}
                        isOffRoute={isOffRoute}
                        isRecalculating={isRecalculating}
                        onTestOffRoute={() => simulateOffRoute(setUserLocation)}
                        showRecenterButton={hasUserZoomedOut}
                        onRecenter={handleRecenter}
                        currentSpeed={currentSpeed}
                        activeRule={activeRuleAlert}
                        currentInstruction={currentInstruction}
                        maneuverType={maneuverType}
                    />
                </>
            )}

            {(!navigationMode || isNavigationMinimized) && (
                <MapOverlay
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                    onSearchClear={clearSearch}
                    onSearchFocus={handleSearchFocus}
                    onSearchBlur={handleSearchBlur}

                    searchResults={searchResults}
                    recentSearches={recentSearches}
                    savedPlaces={savedPlaces}
                    isSearching={isSearching}
                    showSearchContainer={showSearchContainer}
                    showRecentSearches={showRecentSearches}
                    onSelectPlace={(place) => {
                        // recents/saved places are separate objects, so indexOf only matches live search results
                        const resultIndex = searchResults.indexOf(place);
                        if (resultIndex !== -1 && searchQuery.trim()) {
                            dashboardEventsService.searchResultSelected(searchQuery.trim(), place.id, resultIndex);
                        }
                        handleSelectPlace(place, false, true);
                    }}
                    onPrepareSearchSelect={prepareSearchSelection}
                    onRemoveRecentSearch={removeRecentSearch}
                    onClearRecentSearches={clearRecentSearches}

                    onCloseSearch={() => {
                        dismissSearchPanel();
                        setSearchResults([]);
                        setSearchQuery('');
                        setSelectedExploreCategory(null);
                        clearExploreResults();
                        setClickedLocation(null);
                    }}

                    selectedDestination={selectedDestination}
                    isNavigating={isNavigating}
                    simulateMovement={simulateMovement}
                    onSimulateToggle={() => setSimulateMovement(!simulateMovement)}
                    onNavigate={() => handleNavigate(setUserLocation)}

                    onClearRoute={() => {
                        handleClearRoute();
                        setClickedLocation(null);
                    }}

                    userLocation={userLocation}
                    mapRef={mapRef}
                    onReportPress={() => setShowReportOptions(true)}
                    onAddPlacePress={() => router.push('/contribution')}
                    onExplorePress={() => setShowExploreSheet(true)}
                    onLocationPress={handleLocationPress}
                    onTaxiPress={() => router.push('/taxi/search')}
                    onVoicePress={handleVoicePress}

                    onVoiceRelease={handleVoiceStop}
                    isRecording={isRecording}
                    isProcessingVoice={isProcessingVoice}
                    showRoutePreview={showRoutePreview}
                    showPlaceDetail={showPlaceDetail}
                    showExploreResults={showExploreResults}
                    voiceNavigationData={voiceNavigationData}
                    onExploreCategory={handleExploreCategory}
                    isExploring={isExploring}
                    selectedExploreCategory={selectedExploreCategory}

                    isNavigationMinimized={isNavigationMinimized}
                    onRestoreNavigation={() => setIsNavigationMinimized(false)}
                    navigationDestination={navigationMode ? selectedDestination : null}
                    routeOrigin={routeOrigin}
                    routeWaypoints={waypoints}
                    routeDestination={selectedDestination}
                    onRouteOriginChange={handleOriginChange}
                    onRouteWaypointsChange={(updated) => {
                        setWaypoints(updated);
                        if (selectedDestination && userLocation) {
                            handleNavigate(setUserLocation, selectedDestination, currentCosting === 'pedestrian' ? 'pedestrian' : 'auto', updated);
                        }
                    }}
                    routeTransportMode={currentCosting === 'pedestrian' ? 'walking' : isFromTaxiSearch ? 'taxi' : 'driving'}
                />
            )}

            {showExploreResults && selectedExploreCategory && (
                <ExploreResultsSheet
                    categoryId={selectedExploreCategory}
                    places={exploreResults}
                    isLoading={isExploring}
                    userLocation={userLocation}
                    onSelectPlace={(place) => handleSelectPlace(place)}
                    onDirections={(place) => handleSelectPlace(place, true)}
                    onClose={handleCloseExploreResults}
                />
            )}

            {showPlaceDetail && selectedDestination && !showRoutePreview && !navigationMode && (
                <PlaceDetailPreview
                    place={selectedDestination}
                    userLocation={userLocation}
                    onDirections={handleDirectionsFromPlaceDetail}
                    onStart={handleStartFromPlaceDetail}
                    onTaxi={handleTaxiFromPlaceDetail}
                    onContribute={handleContributeFromPlaceDetail}
                    onClose={handleClosePlaceDetail}
                />
            )}

            {showRoutePreview && selectedDestination && (
                <RoutePreview
                    distance={remainingDistance}
                    duration={remainingTime}
                    destinationName={selectedDestination.name}
                    simulateMovement={simulateMovement}
                    onSimulateToggle={() => setSimulateMovement(!simulateMovement)}
                    onStartNavigation={() => handleStartNavigation(setUserLocation)}
                    onStartTaxiNavigation={(taxiRoute) => {
                        router.push({
                            pathname: '/taxi/navigation',
                            params: {
                                routeData: JSON.stringify(taxiRoute),
                                simulateMovement: simulateMovement.toString(),
                            },
                        });
                        handleCancelRoutePreview();
                    }}
                    onPreviewTaxiRoute={(taxiRoute) => {
                        router.push({
                            pathname: '/taxi/route-preview',
                            params: { routeData: JSON.stringify(taxiRoute) },
                        });
                        handleCancelRoutePreview();
                    }}
                    onCancel={handleCancelRoutePreview}
                    destination={selectedDestination}
                    userLocation={userLocation}
                    onTaxiRouteChange={(taxiRoute) => setTaxiRouteData(taxiRoute)}
                    initialTaxiRoute={isFromTaxiSearch ? taxiRouteData : null}
                    onModeChange={(mode) => {
                        if (mode === 'walking') {
                            setCurrentCosting('pedestrian');
                            if (selectedDestination && userLocation) {
                                handleNavigate(setUserLocation, selectedDestination, 'pedestrian', waypoints);
                            }
                        } else if (mode === 'driving') {
                            setCurrentCosting('auto');
                            if (selectedDestination && userLocation) {
                                handleNavigate(setUserLocation, selectedDestination, 'auto', waypoints);
                            }
                        }
                    }}
                    initialMode={isFromTaxiSearch ? 'taxi' : currentCosting === 'pedestrian' ? 'walking' : 'driving'}
                    waypoints={waypoints}
                    onWaypointsChange={(updated) => {
                        setWaypoints(updated);
                        if (selectedDestination && userLocation) {
                            handleNavigate(setUserLocation, selectedDestination, currentCosting === 'pedestrian' ? 'pedestrian' : 'auto', updated);
                        }
                    }}
                    origin={routeOrigin}
                    onOriginChange={handleOriginChange}
                    maneuvers={routeManeuversList}
                    onPreviewPress={handleOpenRoutePreview}
                    routeOptions={allRouteOptions.length > 1 ? allRouteOptions.map(r => ({ distance: r.distance, duration: r.duration })) : undefined}
                    selectedRouteIndex={selectedRouteIndex}
                    onSelectRoute={handleSelectRoute}
                    isFetchingRoute={isNavigating}
                />
            )}

            {/* once per campaign; never over an active drive */}
            {!navigationMode && <CampaignBanner />}

            <IncidentReportSheet
                isVisible={showReportOptions}
                onClose={() => {
                    setShowReportOptions(false);
                    setIncidentReportLocation(null);
                }}
                userLocation={reportSheetLocation}
                isNavigating={navigationMode}
                onNavigateToReport={() => setIsOnIncidentReportScreen(true)}
                onIncidentReported={refetch}
            />

            <ExploreSheet
                visible={showExploreSheet}
                onClose={() => setShowExploreSheet(false)}
                userLocation={userLocation}
                onPlaceSelect={handleSelectPlace}
            />

            <NavigationOptionsModal
                visible={showVoiceOptions}
                options={voiceOptions}
                transcription={voiceTranscription}
                disambiguationMessage={voiceDisambiguationMessage}
                isRecording={isRecording}
                onSelectOption={handleOptionSelect}
                onClose={clearVoiceNavigation}
                onPressIn={handleVoiceStart}
                onPressOut={handleVoiceStop}
            />

            <VoiceNavigationModal
                visible={showVoiceModal}
                isRecording={isRecording}
                isProcessing={isProcessingVoice}
                onClose={handleCloseVoiceModal}
                onPressIn={handleVoiceStart}
                onPressOut={handleVoiceStop}
            />

            <ArrivalModal
                visible={showArrivalModal}
                stage={arrivalStage}
                destinationName={selectedDestination?.name}
                onClose={() => setShowArrivalModal(false)}
            />

            {voiceNavStarting && (
                <View
                    className="absolute inset-0 items-center justify-center"
                    style={{ zIndex: 9999, elevation: 20, backgroundColor: appTheme.background }}
                >
                    <ActivityIndicator size="large" color={colors.primary.main} />
                    <Text className="text-base mt-4" style={{ color: appTheme.textSecondary }}>{t('starting-navigation')}</Text>
                </View>
            )}
        </View>
        </MapGlassProvider>
    );
}
