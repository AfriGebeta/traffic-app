import { MapGlassTarget } from '../../../modules/map-glass';
import React, { forwardRef, useState, useImperativeHandle, useRef, useEffect, useLayoutEffect, memo, useMemo, useCallback } from 'react';
import { View, StyleSheet, Text, Image, PixelRatio, AppState, Dimensions, Platform, TouchableOpacity } from 'react-native';
import MapLibreGL from '@maplibre/maplibre-react-native';
import * as ExpoLocation from 'expo-location';
import { GebetaMapRef, GebetaMapProps } from '@gebeta/tiles-react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '../../shared/theme/colors';
import { useTheme } from '../../shared/theme/ThemeContext';
import { MapCompass, type MapCompassRef } from '../../shared/components/MapCompass';
import { useHomeCompassSlot } from '../../shared/utils/homeCompassSlot';
import { MapLoadError } from './MapLoadError';
import { getAppConfig } from '../../shared/config/remoteConfigValues';
import { showToast } from '../../shared/utils/toast';
import { decodePolyline } from '../../shared/utils/polyline';
import { createTaxiRoad, taxiRoadCoordinates, type TaxiRoad } from '../../modules/navigation/utils/taxiRoadGeometry';
import { retargetTaxiMotion, sampleTaxiMotion, type TaxiMotion } from '../../modules/navigation/utils/taxiAnimation';
import {
    buildCumulativeDistances,
    pointAtDistance,
    headingAtDistance,
    sliceFromDistance,
    sliceRangeDistance,
    smoothRouteCorners,
    snapToRouteDistance,
    calculateDistance,
    calculateBearing,
} from '../../modules/navigation/utils/navigationUtils';
import {
    buildCongestionPieces,
    buildCongestionShapes,
    computeCongestionSpans,
    congestionClipKey,
    congestionShapeAt,
    congestionShapesAt,
    type CongestionIncident,
} from '../../modules/navigation/utils/routeCongestion';
import type { CongestionLevel } from '../../modules/incidents/types/incident.types';
import { NAV_MARKER_MAP_IMAGES, useNavMarker } from '../../modules/preferences/store/navMarkerStore';
import { useRouteColor } from '../../modules/preferences/store/routeColorStore';
import { navPerf } from '../../shared/utils/navPerf';
import MapIncidentAccidentIcon from '../../../assets/images/map-incident-accident.svg';
import MapIncidentBadWeatherIcon from '../../../assets/images/map-incident-bad-weather.svg';
import MapIncidentBrokenRoadIcon from '../../../assets/images/map-incident-broken-road.svg';
import MapIncidentClosureIcon from '../../../assets/images/map-incident-closure.svg';
import MapIncidentCrashIcon from '../../../assets/images/map-incident-crash.svg';
import MapIncidentFloodIcon from '../../../assets/images/map-incident-flood.svg';
import MapIncidentGatedCommunityIcon from '../../../assets/images/map-incident-gated-community.svg';
import MapIncidentHazardIcon from '../../../assets/images/map-incident-hazard.svg';
import MapIncidentOtherIcon from '../../../assets/images/map-incident-other.svg';
import MapIncidentRadarIcon from '../../../assets/images/map-incident-radar.svg';
import MapIncidentTrafficJamIcon from '../../../assets/images/map-incident-traffic-jam.svg';

const MAPPIN_IMAGE = require('../../../assets/images/Mappin.png');
const NAV_ARROWHEAD_IMAGE = require('../../../assets/images/nav-arrowhead.png');
const HOME_HEADING_BEAM_IMAGE = require('../../../assets/images/home-heading-beam.png');
const PIN_NORMAL_IMAGE = require('../../../assets/images/pin-normal.png');
const RED_PIN_IMAGE = require('../../../assets/images/red-pin.png');
const WAYPOINT_PIN_IMAGE = require('../../../assets/images/location-pin-2.png');
const MINIBUS_SELECTED_IMAGE = require('../../../assets/images/minibus-selected.png');
const TAXI_MARKER_IMAGE = require('../../../assets/images/taxi-marker.png');

const EXPLORE_FALLBACK_IMAGE = require('../../../assets/images/other.png');

const HOME_FOLLOW_MIN_MOVE_METERS = 25;

const HOME_PAN_PIXEL_TOLERANCE = 30;
const HOME_ZOOM_TOLERANCE = 0.25;

const EMPTY_FEATURE_COLLECTION = { type: 'FeatureCollection' as const, features: [] };
const ROUTE_TAP_RADIUS = 40;
const MAX_MAP_ZOOM = 19;

// drawn bottom to top so a worse level's fade-in blends over the level beside it
const CONGESTION_LEVELS_BY_RANK: CongestionLevel[] = ['low', 'medium', 'high'];
const CONGESTION_RGB: Record<CongestionLevel, string> = {
    low: '250, 204, 21',
    medium: '245, 158, 11',
    high: '220, 38, 38',
};

// an array, not a component: ShapeSource only hands its id to direct children
const congestionLayers = (
    idPrefix: string,
    level: CongestionLevel,
    style: { lineWidth: number; lineOpacity: number },
    belowLayerID?: string
) => {
    const rgb = CONGESTION_RGB[level];
    // round caps would stack where the pieces meet
    const base = { ...style, lineCap: 'butt' as const, lineJoin: 'round' as const };
    return [
        <MapLibreGL.LineLayer
            key="solid"
            id={`${idPrefix}-${level}-solid-layer`}
            belowLayerID={belowLayerID}
            filter={['==', ['get', 'part'], 'solid']}
            style={{ ...base, lineColor: `rgb(${rgb})` }}
        />,
        <MapLibreGL.LineLayer
            key="in"
            id={`${idPrefix}-${level}-in-layer`}
            belowLayerID={belowLayerID}
            filter={['==', ['get', 'part'], 'in']}
            style={{
                ...base,
                lineGradient: ['interpolate', ['linear'], ['line-progress'], 0, `rgba(${rgb}, 0)`, 1, `rgba(${rgb}, 1)`],
            }}
        />,
        <MapLibreGL.LineLayer
            key="out"
            id={`${idPrefix}-${level}-out-layer`}
            belowLayerID={belowLayerID}
            filter={['==', ['get', 'part'], 'out']}
            style={{
                ...base,
                lineGradient: ['interpolate', ['linear'], ['line-progress'], 0, `rgba(${rgb}, 1)`, 1, `rgba(${rgb}, 0)`],
            }}
        />,
    ];
};

const HOME_FOLLOW_MAX_DRIFT_METERS = 120;

const INCIDENT_MIN_ZOOM = 13;
const RULE_MIN_ZOOM = 14;
const MARKER_ZOOM_HYSTERESIS = 0.3;
const MARKER_BOUNDS_PADDING_RATIO = 0.25;
const MARKER_BOUNDS_EPSILON = 1e-4;

type MarkerBounds = [west: number, south: number, east: number, north: number];

// a business with a live offer (Offers chip on); drawn exactly like the category-chip markers
export type OfferPinIcon = 'restaurant' | 'hotel' | 'hospital' | 'repair' | 'bank' | 'atm' | 'gas' | 'parking' | 'other';
export interface OfferPin {
    id: string;
    name: string;
    lat: number;
    lng: number;
    offerId?: string;
    icon: OfferPinIcon;
}
// a cap keeps the native marker count reasonable on low-end phones
const MAX_OFFER_PINS = 40;

const isMarkerLayerVisible = (zoomLevel: number, minZoom: number, wasVisible: boolean) =>
    zoomLevel >= (wasVisible ? minZoom - MARKER_ZOOM_HYSTERESIS : minZoom);

const markerBoundsChanged = (prev: MarkerBounds | null, next: MarkerBounds) => {
    if (!prev) return true;
    const [pw, ps, pe, pn] = prev;
    const [nw, ns, ne, nn] = next;
    if (pe <= pw || pn <= ps) return next.some((value, index) => Math.abs(value - prev[index]) > MARKER_BOUNDS_EPSILON);
    const lngPad = (pe - pw) * MARKER_BOUNDS_PADDING_RATIO;
    const latPad = (pn - ps) * MARKER_BOUNDS_PADDING_RATIO;
    const inside = nw >= pw - lngPad && ne <= pe + lngPad && ns >= ps - latPad && nn <= pn + latPad;
    if (!inside) return true;
    const prevArea = (pe - pw) * (pn - ps);
    const nextArea = (ne - nw) * (nn - ns);
    return nextArea < prevArea * 0.25;
};

const filterMarkersToBounds = <T extends { lat: number; lng: number }>(
    items: T[],
    bounds: MarkerBounds | null,
): T[] => {
    if (!bounds) return items;
    const [west, south, east, north] = bounds;
    if (east <= west || north <= south) return items;
    const lngPad = (east - west) * MARKER_BOUNDS_PADDING_RATIO;
    const latPad = (north - south) * MARKER_BOUNDS_PADDING_RATIO;
    return items.filter(
        (item) =>
            item.lng >= west - lngPad &&
            item.lng <= east + lngPad &&
            item.lat >= south - latPad &&
            item.lat <= north + latPad,
    );
};

const EXPLORE_IMAGES: Record<string, any> = {
    restaurant: require('../../../assets/images/restaurant.png'),
    restaurants: require('../../../assets/images/restaurant.png'),
    hotel: require('../../../assets/images/hotel.png'),
    'gas-station': require('../../../assets/images/gas-station.png'),
    gas: require('../../../assets/images/gas-station.png'),
    parking: require('../../../assets/images/parking.png'),
    hospital: require('../../../assets/images/hospital.png'),
    'repair-shop': require('../../../assets/images/repair-shop.png'),
    repair: require('../../../assets/images/repair-shop.png'),
    bank: require('../../../assets/images/bank.png'),
    atm: require('../../../assets/images/atm.png'),
};

const INCIDENT_SVG_ICONS: Record<string, React.FC<{ width?: number; height?: number }>> = {
    ROAD_CLOSURE: MapIncidentClosureIcon,
    ACCIDENT: MapIncidentAccidentIcon,
    TRAFFIC_JAM: MapIncidentTrafficJamIcon,
    BAD_WEATHER: MapIncidentBadWeatherIcon,
    HAZARD: MapIncidentHazardIcon,
    CRASH: MapIncidentCrashIcon,
    GATED_COMMUNITY: MapIncidentGatedCommunityIcon,
    BROKEN_ROAD: MapIncidentBrokenRoadIcon,
    RADAR: MapIncidentRadarIcon,
    FLOOD: MapIncidentFloodIcon,
    OTHER: MapIncidentOtherIcon,
};

// Pin artwork is 52x60 with the tip at y=54 (rest is drop-shadow padding).
const INCIDENT_PIN_WIDTH = 36;
const INCIDENT_PIN_HEIGHT = 42;
const INCIDENT_PIN_ANCHOR = { x: 0.5, y: 0.9 };

const MAP_TILE_LOADING_BACKGROUND_LIGHT = colors.gray[200];
const MAP_TILE_LOADING_BACKGROUND_DARK = colors.gray[800];

const getTileLoadingBackground = (isDark: boolean) =>
    isDark ? MAP_TILE_LOADING_BACKGROUND_DARK : MAP_TILE_LOADING_BACKGROUND_LIGHT;

const ensureStyleBackgroundLayer = (styleJson: Record<string, any>, isDark: boolean): Record<string, any> => {
    const layers = Array.isArray(styleJson.layers) ? [...styleJson.layers] : [];
    const hasBackground = layers.some((layer) => layer.type === 'background');
    if (hasBackground) {
        return styleJson;
    }
    return {
        ...styleJson,
        layers: [
            {
                id: 'gebeta-map-background',
                type: 'background',
                paint: { 'background-color': getTileLoadingBackground(isDark) },
            },
            ...layers,
        ],
    };
};

interface ExtendedGebetaMapProps extends Omit<GebetaMapProps, 'center'> {
    center?: [number, number];
    onMapLongPress?: (lngLat: [number, number], event?: any) => void;
    routeGeoJSON?: any;
    routeStyle?: {
        color?: string;
        width?: number;
        opacity?: number;
        isDotted?: boolean;
    };
    isNavigating?: boolean;
    userLocation?: { lat: number; lng: number; accuracy?: number; speed?: number } | null;
    userHeading?: number;
    showUserLocationMarker?: boolean;
    /** unused since the native UserLocation puck was replaced (the app's location comes from UserLocationContext) */
    onUserLocationUpdate?: (location: { lat: number; lng: number }) => void;
    onRegionCenterChange?: (center: [number, number]) => void;
    onUserInteraction?: () => void;
    incidents?: Array<{
        id: string;
        lat: number;
        lng: number;
        type: {
            name: string;
            label: string;
            icon: string | null;
        };
        customType?: string | null;
        description: string;
        congestionLevel?: CongestionLevel | null;
        heading?: number | null;
        expiresAt?: string;
    }>;
    rules?: Array<{
        id: string;
        lat: number;
        lng: number;
        type: {
            img: string;
            name: string;
        };
    }>;
    selectedLocation?: { lat: number; lng: number } | null;
    clickedLocation?: { lat: number; lng: number } | null;
    selectedDestination?: { latitude: number; longitude: number; name: string } | null;
    routeOrigin?: { latitude: number; longitude: number; name: string } | null;
    explorePlaces?: Array<{
        name: string;
        latitude: number;
        longitude: number;
        type: string;
    }>;
    exploreCategory?: string | null;
    onExplorePlacePress?: (place: any) => void;
    offerPins?: OfferPin[];
    onOfferPinPress?: (pin: OfferPin) => void;
    // pins inside the visible area after each camera move (for "seen" counts)
    onOfferPinsVisible?: (pins: OfferPin[]) => void;
    taxiStations?: Array<{
        id: number;
        name: string;
        lat: number;
        lng: number;
        type: 'start' | 'end' | 'intermediate';
    }>;
    taxiWalkRoutes?: Array<{
        type: 'origin' | 'transfer' | 'destination';
        polyline: string;
        coordinates?: Array<[number, number]>;
    }>;
    taxiRouteSegments?: Array<{
        coordinates: Array<[number, number]>;
        cost: number;
        from: string;
        to: string;
    }>;
    isTaxiNavigation?: boolean;
    currentTaxiSegmentIndex?: number;
    segmentedRoutes?: Array<{
        geoJSON: any;
        isWalking: boolean;
        segmentIndex: number;
    }>;
    routeEpoch?: number;
    taxiActiveRouteGeoJSON?: any;
    waypointMarkers?: Array<{ latitude: number; longitude: number; name: string }>;
    activeSegmentGeoJSON?: any;
    previewStepLocation?: { lng: number; lat: number } | null;
    externalCameraControl?: boolean;
    isHomeMap?: boolean;
    //position the cam purely from the initial center
    staticInitialCamera?: boolean;
    freeCamera?: boolean;
    maneuvers?: Array<{ begin_shape_index: number; type?: number }>;
    boundingBox?: {
        north: number;
        south: number;
        east: number;
        west: number;
    } | null;
    alternativeRoutesGeoJSON?: any[];
    routeTimeLabels?: Array<{ coordinate: [number, number]; label: string; isPrimary: boolean; altIndex?: number }>;
    onAlternativeRoutePress?: (altIndex: number) => void;
}


// the bearing between two lat/lng points
const calcBearing = (
    from: { lat: number; lng: number },
    to: { lat: number; lng: number }
): number => {
    const lat1 = from.lat * Math.PI / 180;
    const lat2 = to.lat * Math.PI / 180;
    const dLng = (to.lng - from.lng) * Math.PI / 180;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
};



const NavigationMarker = memo(forwardRef<any, {
    lat: number;
    lng: number;
    heading: number;
    visible: boolean;
    hidden: boolean;
}>(({
    lat,
    lng,
    heading,
    visible,
    hidden,
}, ref) => {
    const marker = useNavMarker();
    const shape = useMemo(() => ({
        type: 'Feature' as const,
        properties: { heading },
        geometry: { type: 'Point' as const, coordinates: [lng, lat] },
    }), [lat, lng, heading]);

    if (!visible) return null;

    return (
        <MapLibreGL.ShapeSource ref={ref} id="nav-marker-source" shape={shape}>
            <MapLibreGL.SymbolLayer
                id="nav-marker-layer"
                style={{
                    iconImage: marker.mapImage,
                    iconSize: marker.iconSize,
                    iconRotate: ['get', 'heading'],
                    iconRotationAlignment: 'map',
                    // upright on the tilted map (not lying flat), like mobile-gps-tests' car and like the screen overlay puck
                    iconPitchAlignment: 'viewport',
                    iconAllowOverlap: true,
                    iconIgnorePlacement: true,
                    iconAnchor: 'center',
                    iconOpacity: hidden ? 0 : 1,
                }}
            />
        </MapLibreGL.ShapeSource>
    );
}));
NavigationMarker.displayName = 'NavigationMarker';

const HOME_PUCK_MIN_MOVE_M = 1;
const HOME_PUCK_GLIDE_MS = 500;
const HOME_PUCK_MIN_TURN_DEG = 3;
const HOME_PUCK_HEADING_MIN_MS = 100;
const HOME_PUCK_MIN_ACC_CHANGE_M = 2;
const HOME_PUCK_MIN_ACC_CHANGE_RATIO = 0.1;
const HOME_PUCK_MAX_ACC_M = 1000;

type HomePuckState = { lat: number; lng: number; acc: number | null };

const metresPerPxZ0 = (lat: number) => 78271.517 * Math.cos((lat * Math.PI) / 180);

const homePuckFeature = (p: HomePuckState, heading: number | null) => {
    const properties: Record<string, number> = {};
    if (heading != null) properties.heading = heading;
    if (p.acc != null && p.acc > 0) {
        const r0 = Math.min(p.acc, HOME_PUCK_MAX_ACC_M) / metresPerPxZ0(p.lat);
        properties.acc0 = r0;
        properties.acc22 = r0 * 2 ** 22;
    }
    return {
        type: 'Feature' as const,
        properties,
        geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
    };
};
// setNativeProps takes the shape as a JSON string; the `shape` prop takes the object
const homePuckShape = (p: HomePuckState, heading: number | null) => JSON.stringify(homePuckFeature(p, heading));

const accuracyChanged = (a: number | null, b: number | null) => {
    if (a == null || b == null) return a !== b;
    const d = Math.abs(a - b);
    return d >= HOME_PUCK_MIN_ACC_CHANGE_M && d >= HOME_PUCK_MIN_ACC_CHANGE_RATIO * Math.max(a, b);
};

/** Phone compass heading for the home puck: null until the first reading (and forever on phones without a compass). */
const useHomeHeading = (enabled: boolean): number | null => {
    const [heading, setHeading] = useState<number | null>(null);
    useEffect(() => {
        if (!enabled) return;
        let sub: { remove: () => void } | null = null;
        let cancelled = false;
        let last: number | null = null;
        let lastAt = 0;
        const start = async () => {
            try {
                const s = await ExpoLocation.watchHeadingAsync((h) => {
                    const deg = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
                    if (!Number.isFinite(deg)) return;
                    const now = Date.now();
                    if (now - lastAt < HOME_PUCK_HEADING_MIN_MS) return;
                    if (last != null && angleDiff(last, deg) < HOME_PUCK_MIN_TURN_DEG) return;
                    last = deg;
                    lastAt = now;
                    setHeading(deg);
                });
                if (cancelled) s.remove(); else sub = s;
            } catch {
                // no compass: the puck shows no heading
            }
        };
        const stop = () => { sub?.remove(); sub = null; };
        void start();
        // sensors off while the app is in the background
        const appSub = AppState.addEventListener('change', (state) => {
            if (state === 'active') { if (!sub) void start(); } else stop();
        });
        return () => { cancelled = true; stop(); appSub.remove(); };
    }, [enabled]);
    return heading;
};

const HomeLocationPuck = memo(({ lat, lng, accuracy }: { lat: number; lng: number; accuracy?: number }) => {
    const heading = useHomeHeading(true);
    const srcRef = useRef<any>(null);
    const acc = accuracy != null && Number.isFinite(accuracy) ? accuracy : null;
    // drawn state, and the glide in progress
    const drawnRef = useRef<HomePuckState | null>(null);
    const headingRef = useRef<number | null>(heading);
    const rafRef = useRef<number | null>(null);
    const [initialShape] = useState(() => homePuckFeature({ lat, lng, acc }, heading));

    useEffect(() => {
        headingRef.current = heading;
        const d = drawnRef.current;
        if (d) srcRef.current?.setNativeProps({ shape: homePuckShape(d, heading) });
    }, [heading]);

    useEffect(() => {
        const from = drawnRef.current;
        if (!from) {
            drawnRef.current = { lat, lng, acc };
            return;
        }
        // change gate: GPS jitter of a still phone (position or accuracy) does not redraw the puck, so the map stays idle
        const moved = metresBetween(from.lat, from.lng, lat, lng) >= HOME_PUCK_MIN_MOVE_M;
        if (!moved && !accuracyChanged(from.acc, acc)) return;
        if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
        const t0 = Date.now();
        const to = { lat, lng, acc };
        // glide position and circle together; the loop ends with the glide
        const step = () => {
            const k = Math.min(1, (Date.now() - t0) / HOME_PUCK_GLIDE_MS);
            const cur: HomePuckState = {
                lat: from.lat + (to.lat - from.lat) * k,
                lng: from.lng + (to.lng - from.lng) * k,
                acc: from.acc != null && to.acc != null ? from.acc + (to.acc - from.acc) * k : to.acc,
            };
            drawnRef.current = cur;
            srcRef.current?.setNativeProps({ shape: homePuckShape(cur, headingRef.current) });
            rafRef.current = k < 1 ? requestAnimationFrame(step) : null;
        };
        rafRef.current = requestAnimationFrame(step);
    }, [lat, lng, acc]);

    useEffect(() => () => { if (rafRef.current != null) cancelAnimationFrame(rafRef.current); }, []);

    return (
        <MapLibreGL.ShapeSource ref={srcRef} id="home-puck-source" shape={initialShape}>
            <MapLibreGL.CircleLayer
                id="home-puck-accuracy"
                filter={['has', 'acc0']}
                style={{
                    circleRadius: ['interpolate', ['exponential', 2], ['zoom'], 0, ['get', 'acc0'], 22, ['get', 'acc22']],
                    circleColor: '#4285F4',
                    circleOpacity: 0.12,
                    circleStrokeColor: '#4285F4',
                    circleStrokeWidth: 1,
                    circleStrokeOpacity: 0.3,
                    circlePitchAlignment: 'map',
                }}
            />
            <MapLibreGL.SymbolLayer
                id="home-puck-beam"
                filter={['has', 'heading']}
                style={{
                    iconImage: 'homeHeadingBeam',
                    iconSize: 0.25,
                    iconAnchor: 'bottom',
                    iconRotate: ['get', 'heading'],
                    iconRotationAlignment: 'map',
                    iconPitchAlignment: 'map',
                    iconAllowOverlap: true,
                    iconIgnorePlacement: true,
                }}
            />
            <MapLibreGL.CircleLayer
                id="home-puck-shadow"
                style={{ circleRadius: 12, circleColor: '#000000', circleOpacity: 0.22, circleBlur: 0.9, circleTranslate: [0, 1.5] }}
            />
            <MapLibreGL.CircleLayer
                id="home-puck-dot"
                style={{ circleRadius: 8, circleColor: '#4285F4', circleStrokeColor: '#FFFFFF', circleStrokeWidth: 3, circlePitchAlignment: 'map' }}
            />
        </MapLibreGL.ShapeSource>
    );
});
HomeLocationPuck.displayName = 'HomeLocationPuck';

const WALK_DASH_PATTERN = [0.1, 2];


// small enough to read as a settle rather than a jump, large enough that the native
// camera treats it as a real move instead of collapsing it into a no-op
const PREVIEW_CAMERA_WAKE_ZOOM_NUDGE = 0.4;

const useForegroundEpoch = () => {
    const [epoch, setEpoch] = useState(0);

    useEffect(() => {
        const subscription = AppState.addEventListener('change', (state) => {
            if (state === 'active') setEpoch((value) => value + 1);
        });
        return () => subscription.remove();
    }, []);

    return epoch;
};

const taxiLineAtPosition = (geoJSON: any, road: TaxiRoad | null, lat: number, lng: number) => ({
    ...geoJSON,
    geometry: { ...geoJSON.geometry, coordinates: taxiRoadCoordinates(road, lat, lng) },
});

const AnimatedSegmentedRoutes = memo(({
    segmentedRoutes,
    animatedLat,
    animatedLng,
    currentTaxiSegmentIndex,
    routeEpoch = 0,
    taxiActiveRouteGeoJSON,
    updatePositionRef,
}: {
    segmentedRoutes: Array<{ geoJSON: any; isWalking: boolean; segmentIndex: number }>;
    animatedLat: number;
    animatedLng: number;
    currentTaxiSegmentIndex?: number;
    routeEpoch?: number;
    taxiActiveRouteGeoJSON?: any;
    updatePositionRef: React.MutableRefObject<((lat: number, lng: number) => void) | null>;
}) => {
    const activeSourceRef = useRef<any>(null);
    const activeRoad = useMemo(() => createTaxiRoad(taxiActiveRouteGeoJSON?.geometry?.coordinates),
        [taxiActiveRouteGeoJSON]);
    useLayoutEffect(() => {
        const active = segmentedRoutes.find(seg => seg.segmentIndex === currentTaxiSegmentIndex);
        updatePositionRef.current = active ? (lat, lng) => {
            activeSourceRef.current?.setNativeProps({
                shape: JSON.stringify(taxiLineAtPosition(active.geoJSON, activeRoad, lat, lng)),
            });
        } : null;
        return () => { updatePositionRef.current = null; };
    }, [segmentedRoutes, currentTaxiSegmentIndex, updatePositionRef, activeRoad]);

    const animatedSegments = useMemo(() => {
        return segmentedRoutes.map((seg) => {
            if (currentTaxiSegmentIndex != null && seg.segmentIndex < currentTaxiSegmentIndex) {
                return { ...seg, geoJSON: { ...seg.geoJSON, geometry: { ...seg.geoJSON.geometry, coordinates: [] } } };
            }
            if (seg.segmentIndex !== currentTaxiSegmentIndex) return seg;
            return { ...seg, geoJSON: taxiLineAtPosition(seg.geoJSON, activeRoad, animatedLat, animatedLng) };
        });
    }, [segmentedRoutes, animatedLat, animatedLng, currentTaxiSegmentIndex, activeRoad]);

    const foregroundEpoch = useForegroundEpoch();

    return (
        <>
            {animatedSegments.map((route) => {
                const lineWidth = route.isWalking ? 10 : 16;
                const lineStyle: any = {
                    lineColor: route.isWalking ? '#EF4444' : '#3B82F6',
                    lineWidth,
                    lineOpacity: currentTaxiSegmentIndex === route.segmentIndex ? 1 : 0.7,
                    lineCap: 'round',
                    lineJoin: 'round',
                };
                if (route.isWalking) {
                    lineStyle.lineDasharray = WALK_DASH_PATTERN;
                }

                return (
                    <MapLibreGL.ShapeSource
                        key={`taxi-${routeEpoch}-${route.segmentIndex}-${foregroundEpoch}`}
                        id={`taxi-${routeEpoch}-${route.segmentIndex}-${foregroundEpoch}-source`}
                        ref={route.segmentIndex === currentTaxiSegmentIndex ? activeSourceRef : undefined}
                        shape={route.geoJSON}
                    >
                        <MapLibreGL.LineLayer
                            id={`taxi-${routeEpoch}-${route.segmentIndex}-${foregroundEpoch}-casing-layer`}
                            belowLayerID="nav-marker-layer"
                            style={{
                                lineColor: '#1e3a8a', lineWidth: 20,
                                lineOpacity: route.isWalking ? 0 : 0.5,
                                lineCap: 'round', lineJoin: 'round'
                            }}
                        />
                        <MapLibreGL.LineLayer
                            key="walk"
                            id={`taxi-${routeEpoch}-${route.segmentIndex}-${foregroundEpoch}-walk-layer`}
                            belowLayerID="nav-marker-layer"
                            style={{
                                ...lineStyle, lineColor: '#EF4444', lineWidth: 10,
                                lineDasharray: WALK_DASH_PATTERN,
                                lineOpacity: route.isWalking ? lineStyle.lineOpacity : 0
                            }}
                        />
                        <MapLibreGL.LineLayer
                            key="taxi"
                            id={`taxi-${routeEpoch}-${route.segmentIndex}-${foregroundEpoch}-taxi-layer`}
                            belowLayerID="nav-marker-layer"
                            style={{
                                lineColor: '#3B82F6', lineWidth: 16,
                                lineCap: 'round', lineJoin: 'round',
                                lineOpacity: route.isWalking ? 0 : lineStyle.lineOpacity
                            }}
                        />
                    </MapLibreGL.ShapeSource>
                );
            })}
        </>
    );
});
AnimatedSegmentedRoutes.displayName = 'AnimatedSegmentedRoutes';


interface AnimatedNavLayerProps {
    userLocation: { lat: number; lng: number; accuracy?: number; speed?: number } | null;
    isNavigating: boolean;
    routeGeoJSON: any;
    routeLineStyle: any;
    segmentedRoutes?: Array<{ geoJSON: any; isWalking: boolean; segmentIndex: number }>;
    routeEpoch?: number;
    taxiActiveRouteGeoJSON?: any;
    isTaxiNavigation?: boolean;
    currentTaxiSegmentIndex?: number;
    imagesLoaded: boolean;
    moveCamera?: (center: [number, number], heading: number) => void;
    cameraLocked: boolean;
    maneuvers?: Array<{ begin_shape_index: number; type?: number }>;
    incidents?: CongestionIncident[];
}


const NAV_LINE_MS = 33;
const NAV_LINE_TRIM_AHEAD_M = 0;
const NAV_LINE_LAG_COMP_S = 0.15;
const NAV_CAMERA_MS = 0;

const NAV_ARROW_SHOW_M = 300;
const NAV_ARROW_PASS_M = 0;
const NAV_ARROW_BACK_M = 22;
const NAV_ARROW_FWD_M = 15;

const NAV_ARROW_TURN_TYPES = new Set([9, 10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 26, 27]);
const NAV_PUCK_SCREEN_FRACTION = 0.68;
const NAV_PUCK_OVERLAY_SIZE = 48;
const NAV_PUCK_FORWARD_PX = 4;
const navCameraPaddingTop = (mapHeight: number, fraction = NAV_PUCK_SCREEN_FRACTION) => {
    const desiredDp = (2 * fraction - 1) * mapHeight;
    return Math.max(0, Math.round(desiredDp / PixelRatio.getFontScale()));
};

const NAV_HEADING_TAU = 0.10;
const NAV_V_SMOOTH = 0.35;
const NAV_STOP_SPEED = 0.7;
const NAV_CORR_TAU = 0.6;
const NAV_FREE_TAU = 0.072;
const NAV_DT_CLAMP_S = 0.1;
const NAV_HEADING_LOOKAHEAD = 25;

const NAV_SNAP_BACK_TOLERANCE_M = 2;
const NAV_BACKTRACK_MIN_M = 10;
const NAV_UNSNAP_M = 14;
const NAV_RESNAP_M = 12;

const NAV_UNSNAP_ACC_FACTOR = 1.5;
const NAV_UNSNAP_DEBOUNCE_MS = 3000;
const NAV_UNSNAP_HEADING_ANGLE = 70;
const NAV_UNSNAP_HEADING_MIN_DIST = 8;
const NAV_UNSNAP_HEADING_MIN_MOVE = 8;

const NAV_LINE_MODE: 'grey' | 'split' | 'slice' = 'grey';
const NAV_LINE_NEAR_M = 400;
const NAV_LINE_NEAR_MIN_M = 100;
const NAV_GREY_MS = 500;
const NAV_GREY_MIN_M = 1;
const NAV_GREY_CORE = '#C2C1D2';
const NAV_GREY_CASING = '#808086';
const NAV_CASING_COLOR = '#1e3a8a';
const NAV_LINE_FALLBACK_COLOR = '#4285F4';

const drivenGradient = (fraction: number, driven: string, ahead: string): any => {
    if (fraction <= 0.0005) return ['step', ['line-progress'], ahead, 1, ahead];
    if (fraction >= 0.9995) return ['step', ['line-progress'], driven, 1, driven];
    return ['step', ['line-progress'], driven, fraction, ahead];
};

const NavGreyLineLayers = memo(({
    setDrivenRef,
    totalM,
    lineWidth,
    lineColor,
    sourceID,
}: {
    setDrivenRef: React.MutableRefObject<((s: number) => void) | null>;
    totalM: number;
    lineWidth: number;
    lineColor: string;
    sourceID?: string;
}) => {
    const [drivenM, setDrivenM] = useState(0);
    useLayoutEffect(() => {
        setDrivenRef.current = setDrivenM;
        return () => { setDrivenRef.current = null; };
    }, [setDrivenRef]);
    const fraction = totalM > 0 ? Math.min(1, Math.max(0, drivenM / totalM)) : 0;
    return (
        <>
            <MapLibreGL.LineLayer
                id="route-nav-casing-layer"
                sourceID={sourceID}
                belowLayerID="nav-marker-layer"
                style={{
                    lineGradient: drivenGradient(fraction, NAV_GREY_CASING, NAV_CASING_COLOR),
                    lineWidth: lineWidth + 4,
                    lineOpacity: 0.5,
                    lineCap: 'round',
                    lineJoin: 'round',
                }}
            />
            <MapLibreGL.LineLayer
                id="route-nav-animated-layer"
                sourceID={sourceID}
                belowLayerID="nav-marker-layer"
                style={{
                    lineGradient: drivenGradient(fraction, NAV_GREY_CORE, lineColor),
                    lineWidth,
                    lineOpacity: 1,
                    lineCap: 'round',
                    lineJoin: 'round',
                }}
            />
        </>
    );
});
NavGreyLineLayers.displayName = 'NavGreyLineLayers';

const NAV_REDRAW_GATE = true;
const NAV_REDRAW_MIN_M = 0.01;
const NAV_REDRAW_MIN_DEG = 0.05;
const NAV_REDRAW_HEARTBEAT_MS = 500;
const NAV_SETTLE_M = 0.05;
const NAV_SETTLE_DEG = 0.1;

const NAV_DRAW_MIN_MS = 28;

const NAV_MAP_FPS: number | undefined = undefined;

const NAV_SURFACE_VIEW = true;

const NAV_PITCH = 50;

const metresBetween = (aLat: number, aLng: number, bLat: number, bLng: number) => {
    const dy = (bLat - aLat) * 111_320;
    const dx = (bLng - aLng) * 111_320 * Math.cos((aLat * Math.PI) / 180);
    return Math.hypot(dx, dy);
};

const lineFeature = (coordinates: [number, number][]) => (
    coordinates.length >= 2
        ? { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates } }
        : EMPTY_FEATURE_COLLECTION
);

const angleDiff = (a: number, b: number) => {
    let diff = Math.abs(a - b);
    if (diff > 180) diff = 360 - diff;
    return diff;
};

const AnimatedNavLayer = memo(({
    userLocation,
    isNavigating,
    routeGeoJSON,
    routeLineStyle,
    segmentedRoutes,
    routeEpoch,
    taxiActiveRouteGeoJSON,
    isTaxiNavigation,
    currentTaxiSegmentIndex,
    imagesLoaded,
    moveCamera,
    cameraLocked,
    maneuvers,
    incidents,
}: AnimatedNavLayerProps) => {
    const taxiRoad = useMemo(() => createTaxiRoad(taxiActiveRouteGeoJSON?.geometry?.coordinates),
        [taxiActiveRouteGeoJSON]);
    const rawCoords: [number, number][] | undefined = routeGeoJSON?.geometry?.coordinates;
    const coords = useMemo(
        () => (!isTaxiNavigation && rawCoords && rawCoords.length > 2 ? smoothRouteCorners(rawCoords) : rawCoords),
        [rawCoords, isTaxiNavigation]
    );
    const useRouteModel = !isTaxiNavigation && !!coords && coords.length > 1;

    const cum = useMemo(
        () => (coords && coords.length > 1 ? buildCumulativeDistances(coords) : null),
        [coords]
    );

    const [render, setRender] = useState({ lat: 0, lng: 0, heading: 0 });
    const [lineS, setLineS] = useState(0);
    const [arrowIdx, setArrowIdx] = useState(-1);

    const maneuverS = useMemo(() => {
        if (!coords || !cum || !rawCoords || !maneuvers || maneuvers.length < 3) return [];
        return maneuvers
            .slice(1, -1)
            .filter((m) => m.type == null || NAV_ARROW_TURN_TYPES.has(m.type))
            .map((m) => {
                const idx = Math.min(Math.max(m.begin_shape_index, 0), rawCoords.length - 1);
                const [lngM, latM] = rawCoords[idx];
                return snapToRouteDistance(coords, cum, latM, lngM, 0, Number.POSITIVE_INFINITY).s;
            })
            .sort((a, b) => a - b);
    }, [coords, cum, rawCoords, maneuvers]);

    const isDashed = !!routeLineStyle.lineDasharray;
    const lineMode = NAV_LINE_MODE === 'grey' && isDashed ? 'split' : NAV_LINE_MODE;
    const greyLine = lineMode === 'grey';
    const splitLine = lineMode === 'split';
    const congestionPieces = useMemo(() => {
        if (!useRouteModel || !coords || !cum || isDashed || !incidents?.length) return [];
        return buildCongestionPieces(computeCongestionSpans(coords, cum, incidents));
    }, [useRouteModel, coords, cum, isDashed, incidents]);
    // the tick reads pieces from a ref so new incidents don't restart the animation loop
    const congestionPiecesRef = useRef(congestionPieces);
    const congestionSrcRefs = useRef<Record<CongestionLevel, any>>({ low: null, medium: null, high: null });
    const congestionKeysRef = useRef<Record<CongestionLevel, string>>({ low: '', medium: '', high: '' });
    useEffect(() => {
        congestionPiecesRef.current = congestionPieces;
        congestionKeysRef.current = { low: '', medium: '', high: '' };
    }, [congestionPieces]);

    const puckSrcRef = useRef<any>(null);
    const lineSrcRef = useRef<any>(null);
    const farLineSrcRef = useRef<any>(null);
    const farStartRef = useRef(-1);
    const forceDrawRef = useRef(true);
    const greySetRef = useRef<((s: number) => void) | null>(null);
    const taxiLineFrameRef = useRef<((lat: number, lng: number) => void) | null>(null);

    const renderedSRef = useRef(0);
    const vRef = useRef(0);
    const arrowIdxRef = useRef(-1);
    const lastFixRef = useRef<{ s: number; t: number } | null>(null);
    const firstRef = useRef(true);
    const headingRef = useRef(0);

    const freeRoamRef = useRef(false);
    const freeTargetRef = useRef({ lat: 0, lng: 0 });
    const freeCurRef = useRef({ lat: 0, lng: 0 });
    const lastOnRouteSRef = useRef(0);
    const unsnapStartRef = useRef<number | null>(null);
    const prevRawRef = useRef<{ lat: number; lng: number } | null>(null);
    const taxiCurRef = useRef({ lat: 0, lng: 0 });
    const taxiToRef = useRef({ lat: 0, lng: 0 });
    const taxiMotionRef = useRef<TaxiMotion | null>(null);

    useEffect(() => {
        firstRef.current = true;
        taxiMotionRef.current = null;
        lastFixRef.current = null;
        renderedSRef.current = 0;
        vRef.current = 0;
        freeRoamRef.current = false;
        lastOnRouteSRef.current = 0;
        unsnapStartRef.current = null;
        prevRawRef.current = null;
        setLineS(0);
        arrowIdxRef.current = -1;
        setArrowIdx(-1);
        farStartRef.current = -1;
        forceDrawRef.current = true;
        greySetRef.current?.(0);
    }, [coords]);

    useEffect(() => {
        forceDrawRef.current = true;
    }, [cameraLocked]);

    useEffect(() => {
        if (!isNavigating || !userLocation) return;

        if (isTaxiNavigation) {
            const target = { lat: userLocation.lat, lng: userLocation.lng };
            taxiMotionRef.current = retargetTaxiMotion(
                taxiMotionRef.current, target, Date.now(), getAppConfig().navGpsIntervalMs, taxiRoad
            );
            if (firstRef.current) {
                firstRef.current = false;
                taxiCurRef.current = target;
                setRender({ ...target, heading: headingRef.current });
            }
            return;
        }

        if (!useRouteModel || !coords || !cum) {
            if (firstRef.current) {
                firstRef.current = false;
                taxiCurRef.current = { lat: userLocation.lat, lng: userLocation.lng };
            }
            taxiToRef.current = { lat: userLocation.lat, lng: userLocation.lng };
            return;
        }

        const now = Date.now();
        const searchWindow = freeRoamRef.current ? Number.POSITIVE_INFINITY : 400;
        const { s: snappedS, distance } = snapToRouteDistance(
            coords, cum, userLocation.lat, userLocation.lng,
            firstRef.current ? 0 : renderedSRef.current,
            searchWindow
        );

        const prevFixS = lastFixRef.current?.s;
        const routeS = prevFixS != null
            ? Math.max(snappedS, prevFixS - NAV_SNAP_BACK_TOLERANCE_M)
            : snappedS;

        if (firstRef.current) {
            firstRef.current = false;
            freeRoamRef.current = false;
            renderedSRef.current = routeS;
            vRef.current = userLocation.speed != null && userLocation.speed >= 0 ? userLocation.speed : 0;
            lastOnRouteSRef.current = routeS;
            headingRef.current = headingAtDistance(coords, cum, routeS);
            lastFixRef.current = { s: routeS, t: now };
            prevRawRef.current = { lat: userLocation.lat, lng: userLocation.lng };
            const [lng0, lat0] = pointAtDistance(coords, cum, routeS);
            setRender({ lat: lat0, lng: lng0, heading: headingRef.current });
            setLineS(routeS);
            return;
        }

        let free: boolean;
        if (freeRoamRef.current) {
            free = distance > NAV_RESNAP_M;
        } else {
            const acc = userLocation.accuracy;
            const beyondNoise = acc == null ? true : distance > acc * NAV_UNSNAP_ACC_FACTOR;
            const positionOff = distance > NAV_UNSNAP_M && beyondNoise;

            let headingOff = false;
            const prev = prevRawRef.current;
            if (prev && distance > NAV_UNSNAP_HEADING_MIN_DIST) {
                const moved = calculateDistance(prev.lat, prev.lng, userLocation.lat, userLocation.lng);
                if (moved > NAV_UNSNAP_HEADING_MIN_MOVE) {
                    const travel = calcBearing(prev, { lat: userLocation.lat, lng: userLocation.lng });
                    const routeB = headingAtDistance(coords, cum, routeS);
                    let dh = Math.abs(travel - routeB);
                    if (dh > 180) dh = 360 - dh;
                    headingOff = dh > NAV_UNSNAP_HEADING_ANGLE;
                }
            }

            if (positionOff || headingOff) {
                if (unsnapStartRef.current == null) unsnapStartRef.current = now;
                free = now - unsnapStartRef.current >= NAV_UNSNAP_DEBOUNCE_MS;
            } else {
                unsnapStartRef.current = null;
                free = false;
            }
        }

        if (free) {
            if (!freeRoamRef.current) {
                const [lngL, latL] = pointAtDistance(coords, cum, renderedSRef.current);
                freeCurRef.current = { lat: latL, lng: lngL };
            }
            freeRoamRef.current = true;
            freeTargetRef.current = { lat: userLocation.lat, lng: userLocation.lng };
        } else if (freeRoamRef.current) {
            freeRoamRef.current = false;
            unsnapStartRef.current = null;
            renderedSRef.current = routeS;
            vRef.current = userLocation.speed != null && userLocation.speed >= 0 ? userLocation.speed : 0;
            lastFixRef.current = { s: routeS, t: now };
            lastOnRouteSRef.current = routeS;
        } else {
            unsnapStartRef.current = null;
            const prev = lastFixRef.current!;
            const dtFix = Math.max(0.001, (now - prev.t) / 1000);
            const alongRate = (routeS - prev.s) / dtFix;
            let measured = alongRate;
            if (measured < 0) measured = 0;
            if (measured > 60) measured = 60;
            const goingBackward = alongRate < -NAV_STOP_SPEED;
            const sample = !goingBackward && userLocation.speed != null && userLocation.speed >= 0
                ? userLocation.speed
                : measured;
            if (goingBackward) {
                vRef.current = 0;
            } else if (sample <= NAV_STOP_SPEED) {
                vRef.current = 0;
            } else if (sample < vRef.current) {
                vRef.current = sample;
            } else {
                vRef.current = vRef.current * (1 - NAV_V_SMOOTH) + sample * NAV_V_SMOOTH;
                if (vRef.current < 0.4) vRef.current = 0;
            }
            lastFixRef.current = { s: routeS, t: now };
            lastOnRouteSRef.current = routeS;
        }

        prevRawRef.current = { lat: userLocation.lat, lng: userLocation.lng };
    }, [userLocation?.lat, userLocation?.lng, userLocation?.speed, isNavigating, useRouteModel, coords, cum, isTaxiNavigation, taxiRoad]);

    useEffect(() => {
        if (!isNavigating) {
            firstRef.current = true;
            taxiMotionRef.current = null;
            return;
        }

        let rafId: number;
        let lastLine = 0;
        let lastCam = 0;
        let lastTick = 0;
        let pushed: { lat: number; lng: number; heading: number; t: number } | null = null;
        forceDrawRef.current = true;
        let farPending = false;
        let lastGrey = 0;
        let greyS = Number.NEGATIVE_INFINITY;

        const approach = (cur: number, to: number, alpha: number, settle: number) => (
            NAV_REDRAW_GATE && Math.abs(to - cur) < settle ? to : cur + (to - cur) * alpha
        );
        const approachHeading = (target: number, alpha: number) => {
            let diff = target - headingRef.current;
            if (diff > 180) diff -= 360;
            if (diff < -180) diff += 360;
            if (NAV_REDRAW_GATE && Math.abs(diff) < NAV_SETTLE_DEG) headingRef.current = target;
            else headingRef.current += diff * alpha;
        };
        // ~1 cm in degrees, for the free-roam lat/lng approach
        const SETTLE_DEG_POS = NAV_REDRAW_MIN_M / 111_320;

        const tick = () => {
            const now = Date.now();
            navPerf('nav.frame');
            const dt = lastTick ? Math.min((now - lastTick) / 1000, NAV_DT_CLAMP_S) : 0.016;
            lastTick = now;
            const headAlpha = 1 - Math.exp(-dt / NAV_HEADING_TAU);
            const freeAlpha = 1 - Math.exp(-dt / NAV_FREE_TAU);

            let lat: number, lng: number, heading: number, s: number;

            if (isTaxiNavigation && taxiMotionRef.current) {
                const position = sampleTaxiMotion(taxiMotionRef.current, now);
                lat = position.lat;
                lng = position.lng;
                const cur = taxiCurRef.current;
                if (Math.abs(lng - cur.lng) > 1e-8 || Math.abs(lat - cur.lat) > 1e-8) {
                    const raw = calcBearing(cur, position);
                    let diff = raw - headingRef.current;
                    if (diff > 180) diff -= 360;
                    if (diff < -180) diff += 360;
                    headingRef.current += diff * headAlpha;
                }
                taxiCurRef.current = position;
                heading = headingRef.current;
                s = 0;
            } else if (!useRouteModel || !coords || !cum) {
                const cur = taxiCurRef.current;
                const to = taxiToRef.current;
                lat = approach(cur.lat, to.lat, freeAlpha, SETTLE_DEG_POS);
                lng = approach(cur.lng, to.lng, freeAlpha, SETTLE_DEG_POS);
                taxiCurRef.current = { lat, lng };
                if (Math.abs(to.lat - lat) > 1e-6 || Math.abs(to.lng - lng) > 1e-6) {
                    approachHeading(calcBearing({ lat, lng }, to), headAlpha);
                }
                heading = headingRef.current;
                s = 0;
            } else if (freeRoamRef.current) {
                const cur = freeCurRef.current;
                const to = freeTargetRef.current;
                lat = approach(cur.lat, to.lat, freeAlpha, SETTLE_DEG_POS);
                lng = approach(cur.lng, to.lng, freeAlpha, SETTLE_DEG_POS);
                freeCurRef.current = { lat, lng };
                if (Math.abs(to.lat - lat) > 1e-6 || Math.abs(to.lng - lng) > 1e-6) {
                    approachHeading(calcBearing({ lat, lng }, to), headAlpha);
                }
                heading = headingRef.current;
                s = lastOnRouteSRef.current;
            } else {
                const total = cum[cum.length - 1];

                const fix = lastFixRef.current;
                const sinceFix = fix ? (now - fix.t) / 1000 : 0;
                const targetS = fix ? Math.min(fix.s + vRef.current * sinceFix, total) : renderedSRef.current;

                const corrAlpha = 1 - Math.exp(-dt / NAV_CORR_TAU);
                let newS = approach(renderedSRef.current, targetS, corrAlpha, NAV_SETTLE_M);
                const fixBehind = fix != null && fix.s < renderedSRef.current - NAV_BACKTRACK_MIN_M;
                if (!fixBehind && newS < renderedSRef.current) newS = renderedSRef.current;
                if (newS > total) newS = total;
                s = newS;
                renderedSRef.current = s;
                const pt = pointAtDistance(coords, cum, s);
                lng = pt[0];
                lat = pt[1];
                const aheadPt = pointAtDistance(coords, cum, s + NAV_HEADING_LOOKAHEAD);
                const rawH = (Math.abs(aheadPt[0] - pt[0]) > 1e-7 || Math.abs(aheadPt[1] - pt[1]) > 1e-7)
                    ? calculateBearing(pt, aheadPt)
                    : headingAtDistance(coords, cum, s);
                approachHeading(rawH, headAlpha);
                heading = headingRef.current;
            }

            let draw = true;
            if (NAV_REDRAW_GATE && pushed && !forceDrawRef.current && now - pushed.t < NAV_REDRAW_HEARTBEAT_MS) {
                draw = metresBetween(pushed.lat, pushed.lng, lat, lng) >= NAV_REDRAW_MIN_M
                    || angleDiff(pushed.heading, heading) >= NAV_REDRAW_MIN_DEG;
            }
            if (draw && pushed && !forceDrawRef.current && now - pushed.t < NAV_DRAW_MIN_MS) draw = false;

            if (draw) {
                pushed = { lat, lng, heading, t: now };
                forceDrawRef.current = false;

                if (isTaxiNavigation) taxiLineFrameRef.current?.(lat, lng);
                navPerf('nav.puck');
                puckSrcRef.current?.setNativeProps({
                    shape: JSON.stringify({
                        type: 'Feature',
                        properties: { heading },
                        geometry: { type: 'Point', coordinates: [lng, lat] },
                    }),
                });
            }

            if (draw && useRouteModel && !isTaxiNavigation && coords && cum && now - lastLine >= NAV_LINE_MS) {
                lastLine = now;
                const lineFromS = s + NAV_LINE_TRIM_AHEAD_M + vRef.current * NAV_LINE_LAG_COMP_S;
                if (greyLine) {
                    if (now - lastGrey >= NAV_GREY_MS && Math.abs(s - greyS) >= NAV_GREY_MIN_M) {
                        lastGrey = now;
                        greyS = s;
                        navPerf('nav.line.grey');
                        greySetRef.current?.(s);
                    }
                } else if (splitLine) {
                    const sendFar = () => {
                        farPending = false;
                        navPerf('nav.line.far');
                        farLineSrcRef.current?.setNativeProps({
                            shape: JSON.stringify(lineFeature(sliceFromDistance(coords, cum, farStartRef.current))),
                        });
                    };
                    const farStart = farStartRef.current;
                    if (farPending) {
                        sendFar();
                    } else if (farStart < 0) {
                        farStartRef.current = lineFromS + NAV_LINE_NEAR_M;
                        sendFar();
                    } else if (lineFromS > farStart - NAV_LINE_NEAR_MIN_M || lineFromS < farStart - 2 * NAV_LINE_NEAR_M) {
                        farStartRef.current = lineFromS + NAV_LINE_NEAR_M;
                        farPending = true;
                    }
                    navPerf('nav.line.near');
                    lineSrcRef.current?.setNativeProps({
                        shape: JSON.stringify(lineFeature(sliceRangeDistance(coords, cum, lineFromS, farStartRef.current))),
                    });
                } else {
                    navPerf('nav.line');
                    lineSrcRef.current?.setNativeProps({
                        shape: JSON.stringify({
                            type: 'Feature',
                            properties: {},
                            geometry: {
                                type: 'LineString',
                                coordinates: sliceFromDistance(coords, cum, lineFromS),
                            },
                        }),
                    });
                }

                const pieces = congestionPiecesRef.current;
                if (pieces.length > 0) {
                    for (const level of CONGESTION_LEVELS_BY_RANK) {
                        const key = congestionClipKey(pieces, level, lineFromS);
                        if (key === congestionKeysRef.current[level]) continue;
                        congestionKeysRef.current[level] = key;
                        navPerf('nav.congestion');
                        congestionSrcRefs.current[level]?.setNativeProps({
                            shape: JSON.stringify(congestionShapeAt(coords, cum, pieces, level, lineFromS)),
                        });
                    }
                }
            }

            if (useRouteModel && maneuverS.length > 0) {
                let want = -1;
                for (let i = 0; i < maneuverS.length; i++) {
                    if (s <= maneuverS[i] + NAV_ARROW_PASS_M) {
                        if (maneuverS[i] - s <= NAV_ARROW_SHOW_M) want = i;
                        break;
                    }
                }
                if (want !== arrowIdxRef.current) {
                    arrowIdxRef.current = want;
                    setArrowIdx(want);
                }
            }

            if (draw && moveCamera && now - lastCam >= NAV_CAMERA_MS) {
                lastCam = now;
                navPerf('nav.camera');
                moveCamera([lng, lat], heading);
            }

            rafId = requestAnimationFrame(tick);
        };

        rafId = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(rafId);
    }, [isNavigating, useRouteModel, coords, cum, moveCamera, isTaxiNavigation, maneuverS, greyLine, splitLine]);

    const arrowShapes = useMemo(() => {
        if (!useRouteModel || !coords || !cum || arrowIdx < 0 || arrowIdx >= maneuverS.length) return null;
        const sM = maneuverS[arrowIdx];
        const shaftCoords = sliceRangeDistance(coords, cum, sM - NAV_ARROW_BACK_M, sM + NAV_ARROW_FWD_M);
        if (shaftCoords.length < 2) return null;
        const tip = shaftCoords[shaftCoords.length - 1];
        return {
            shaft: {
                type: 'Feature' as const,
                properties: {},
                geometry: { type: 'LineString' as const, coordinates: shaftCoords },
            },
            head: {
                type: 'Feature' as const,
                properties: { rot: headingAtDistance(coords, cum, sM + NAV_ARROW_FWD_M) },
                geometry: { type: 'Point' as const, coordinates: tip },
            },
        };
    }, [useRouteModel, coords, cum, arrowIdx, maneuverS]);

    const greyShape = useMemo(() => {
        if (!greyLine || !useRouteModel || isTaxiNavigation || !coords || !cum) return null;
        return lineFeature(coords);
    }, [greyLine, useRouteModel, isTaxiNavigation, coords, cum]);

    const cutShape = useMemo(() => {
        if (greyLine || !useRouteModel || isTaxiNavigation || !coords || !cum) return null;
        const fromS = lineS + NAV_LINE_TRIM_AHEAD_M;
        if (splitLine) return lineFeature(sliceRangeDistance(coords, cum, fromS, fromS + NAV_LINE_NEAR_M));
        return {
            type: 'Feature' as const,
            properties: {},
            geometry: {
                type: 'LineString' as const,
                coordinates: sliceFromDistance(coords, cum, fromS),
            },
        };
    }, [useRouteModel, isTaxiNavigation, coords, cum, lineS, greyLine, splitLine]);
    const lineShape = greyShape ?? cutShape;

    const farLineShape = useMemo(() => {
        if (!splitLine || !useRouteModel || isTaxiNavigation || !coords || !cum) return null;
        return lineFeature(sliceFromDistance(coords, cum, lineS + NAV_LINE_TRIM_AHEAD_M + NAV_LINE_NEAR_M));
    }, [useRouteModel, isTaxiNavigation, coords, cum, lineS, splitLine]);

    const congestionShapes = useMemo(
        () => (coords && cum ? congestionShapesAt(coords, cum, congestionPieces, lineS + NAV_LINE_TRIM_AHEAD_M) : null),
        [coords, cum, congestionPieces, lineS]
    );

    return (
        <>
            {isNavigating && isTaxiNavigation && segmentedRoutes && segmentedRoutes.length > 0 && (
                <AnimatedSegmentedRoutes
                    segmentedRoutes={segmentedRoutes}
                    animatedLat={taxiCurRef.current.lat}
                    animatedLng={taxiCurRef.current.lng}
                    updatePositionRef={taxiLineFrameRef}
                    currentTaxiSegmentIndex={currentTaxiSegmentIndex}
                    routeEpoch={routeEpoch}
                    taxiActiveRouteGeoJSON={taxiActiveRouteGeoJSON}
                />
            )}
            {isNavigating && farLineShape && (
                <MapLibreGL.ShapeSource ref={farLineSrcRef} id="route-nav-far-source" shape={farLineShape}>
                    {!routeLineStyle.lineDasharray && (
                        <MapLibreGL.LineLayer
                            id="route-nav-far-casing-layer"
                            belowLayerID="nav-marker-layer"
                            style={{
                                lineColor: '#1e3a8a',
                                lineWidth: (routeLineStyle.lineWidth ?? 16) + 4,
                                lineOpacity: 0.5,
                                lineCap: 'butt',
                                lineJoin: 'round',
                            }}
                        />
                    )}
                    <MapLibreGL.LineLayer
                        id="route-nav-far-layer"
                        belowLayerID="nav-marker-layer"
                        style={{ ...routeLineStyle, lineOpacity: 1, ...(!routeLineStyle.lineDasharray && { lineCap: 'butt' }) }}
                    />
                </MapLibreGL.ShapeSource>
            )}
            {isNavigating && lineShape && greyLine && cum && (
                <MapLibreGL.ShapeSource key="grey" ref={lineSrcRef} id="route-nav-animated-source" shape={lineShape} lineMetrics>
                    <NavGreyLineLayers
                        setDrivenRef={greySetRef}
                        sourceID="route-nav-animated-source"
                        totalM={cum[cum.length - 1]}
                        lineWidth={routeLineStyle.lineWidth ?? 16}
                        lineColor={routeLineStyle.lineColor ?? NAV_LINE_FALLBACK_COLOR}
                    />
                </MapLibreGL.ShapeSource>
            )}
            {isNavigating && lineShape && !greyLine && (
                <MapLibreGL.ShapeSource key="cut" ref={lineSrcRef} id="route-nav-animated-source" shape={lineShape}>
                    {!routeLineStyle.lineDasharray && (
                        <MapLibreGL.LineLayer
                            id="route-nav-casing-layer"
                            belowLayerID="nav-marker-layer"
                            style={{
                                lineColor: '#1e3a8a',
                                lineWidth: (routeLineStyle.lineWidth ?? 16) + 4,
                                lineOpacity: 0.5,
                                lineCap: splitLine ? 'butt' : 'round',
                                lineJoin: 'round',
                            }}
                        />
                    )}
                    <MapLibreGL.LineLayer
                        id="route-nav-animated-layer"
                        belowLayerID="nav-marker-layer"
                        style={{ ...routeLineStyle, lineOpacity: 1, ...(splitLine && !routeLineStyle.lineDasharray && { lineCap: 'butt' }) }}
                    />
                </MapLibreGL.ShapeSource>
            )}
            {/* mounted after the nav line so these layers land above it, under the puck */}
            {isNavigating && lineShape && !isDashed && CONGESTION_LEVELS_BY_RANK.map((level) => (
                <MapLibreGL.ShapeSource
                    key={`route-nav-congestion-${level}-source`}
                    ref={(source: any) => { congestionSrcRefs.current[level] = source; }}
                    id={`route-nav-congestion-${level}-source`}
                    shape={congestionShapes?.[level] ?? EMPTY_FEATURE_COLLECTION}
                    lineMetrics
                >
                    {congestionLayers('route-nav-congestion', level, {
                        lineWidth: routeLineStyle.lineWidth ?? 16,
                        lineOpacity: 1,
                    }, 'nav-marker-layer')}
                </MapLibreGL.ShapeSource>
            ))}
            {isNavigating && arrowShapes && imagesLoaded && (
                <>
                    <MapLibreGL.ShapeSource id="nav-arrow-shaft-source" shape={arrowShapes.shaft}>
                        <MapLibreGL.LineLayer
                            id="nav-arrow-casing-layer"
                            belowLayerID="nav-marker-layer"
                            style={{
                                lineColor: '#1e3a8a',
                                lineWidth: 13,
                                lineCap: 'round',
                                lineJoin: 'round',
                            }}
                        />
                        <MapLibreGL.LineLayer
                            id="nav-arrow-shaft-layer"
                            belowLayerID="nav-marker-layer"
                            style={{
                                lineColor: '#ffffff',
                                lineWidth: 8,
                                lineCap: 'round',
                                lineJoin: 'round',
                            }}
                        />
                    </MapLibreGL.ShapeSource>
                    <MapLibreGL.ShapeSource id="nav-arrow-head-source" shape={arrowShapes.head}>
                        <MapLibreGL.SymbolLayer
                            id="nav-arrow-head-layer"
                            belowLayerID="nav-marker-layer"
                            style={{
                                iconImage: 'navArrowHead',
                                iconSize: 0.35,
                                iconRotate: ['get', 'rot'],
                                iconRotationAlignment: 'map',
                                iconPitchAlignment: 'map',
                                iconAnchor: 'bottom',
                                iconAllowOverlap: true,
                                iconIgnorePlacement: true,
                            }}
                        />
                    </MapLibreGL.ShapeSource>
                </>
            )}
            <NavigationMarker
                ref={puckSrcRef}
                lat={render.lat}
                lng={render.lng}
                heading={render.heading}
                visible={!!isNavigating && !!userLocation && !!imagesLoaded}
                hidden={cameraLocked}
            />
        </>
    );
});
AnimatedNavLayer.displayName = 'AnimatedNavLayer';


export type TrafficMapRef = GebetaMapRef & {
    queryRoadFeatures?: () => Promise<GeoJSON.Feature[]>;
    fitBounds?: (options: {
        coords: [number, number][];
        padding?: { top?: number; right?: number; bottom?: number; left?: number };
        duration?: number;
    }) => void;
};

const CustomGebetaMap = forwardRef<TrafficMapRef, ExtendedGebetaMapProps>(
    ({ apiKey, center, zoom, onMapClick, onMapLongPress, onMapLoaded, mapStyleUrl, mapStyleJson, routeGeoJSON, routeStyle, isNavigating, userLocation, userHeading, showUserLocationMarker, onRegionCenterChange, onUserInteraction, incidents, rules, selectedLocation, clickedLocation, selectedDestination, routeOrigin, explorePlaces, exploreCategory, onExplorePlacePress, offerPins, onOfferPinPress, onOfferPinsVisible, taxiStations, taxiWalkRoutes, taxiRouteSegments, isTaxiNavigation, currentTaxiSegmentIndex, segmentedRoutes, routeEpoch, taxiActiveRouteGeoJSON, waypointMarkers, activeSegmentGeoJSON, previewStepLocation, externalCameraControl, isHomeMap, staticInitialCamera, freeCamera, maneuvers, boundingBox, alternativeRoutesGeoJSON, routeTimeLabels, onAlternativeRoutePress }, ref) => {
        const navPuckFraction = isTaxiNavigation ? 0.52 : NAV_PUCK_SCREEN_FRACTION;
        const navMarker = useNavMarker();
        const routeColor = useRouteColor();
        const { isDark } = useTheme();
        const foregroundEpoch = useForegroundEpoch();
        const [mapStyleState, setMapStyleState] = useState<Record<string, unknown> | null>(() =>
            mapStyleJson ? ensureStyleBackgroundLayer(mapStyleJson as Record<string, any>, isDark) : null
        );
        const cameraRef = useRef<any>(null);
        const mapViewRef = useRef<any>(null);
        const [mapHeight, setMapHeight] = useState(0);
        const mapHeightRef = useRef(0);
        const hasStartedNavigating = useRef(false);
        const homeFollowPausedRef = useRef(false);
        const userHasZoomedOut = useRef(false);
        const lastHomeFollowPanAtRef = useRef(0);
        const lastHomeFollowCenterRef = useRef<{ lat: number; lng: number } | null>(null);
        const lastRegionCenterRef = useRef<[number, number] | null>(null);
        const pendingHomeResetRef = useRef(false);

        const commandedCenterRef = useRef<[number, number] | null>(null);
        const prevCommandedCenterRef = useRef<[number, number] | null>(null);
        const commandedZoomRef = useRef<number | null>(null);
        const lastKnownZoomRef = useRef<number | null>(null);
        const lastSettledCenterRef = useRef<[number, number] | null>(null);

        const markHomeCommand = useCallback((
            commandCenter: [number, number],
            commandZoom?: number,
        ) => {
            prevCommandedCenterRef.current = commandedCenterRef.current;
            commandedCenterRef.current = commandCenter;
            if (commandZoom !== undefined) {
                commandedZoomRef.current = commandZoom;
                lastKnownZoomRef.current = commandZoom;
            }
        }, []);
        const [markerLayerVisibility, setMarkerLayerVisibility] = useState(() => {
            const initialZoom = zoom ?? 15;
            return {
                incidents: initialZoom >= INCIDENT_MIN_ZOOM,
                rules: initialZoom >= RULE_MIN_ZOOM,
            };
        });
        const markerLayerVisibilityRef = useRef(markerLayerVisibility);
        const [markerBounds, setMarkerBounds] = useState<MarkerBounds | null>(null);

        const updateMarkerViewport = useCallback((e: any) => {
            const zoomLevel = e?.properties?.zoomLevel ?? e?.properties?.zoom;

            if (typeof zoomLevel === 'number') {
                const prev = markerLayerVisibilityRef.current;
                const next = {
                    incidents: isMarkerLayerVisible(zoomLevel, INCIDENT_MIN_ZOOM, prev.incidents),
                    rules: isMarkerLayerVisible(zoomLevel, RULE_MIN_ZOOM, prev.rules),
                };
                if (next.incidents !== prev.incidents || next.rules !== prev.rules) {
                    markerLayerVisibilityRef.current = next;
                    setMarkerLayerVisibility(next);
                }
            }

            const visibleBounds = e?.properties?.visibleBounds;
            if (Array.isArray(visibleBounds) && visibleBounds.length === 2) {
                const [ne, sw] = visibleBounds;
                if (Array.isArray(ne) && Array.isArray(sw)) {
                    const next: MarkerBounds = [sw[0], sw[1], ne[0], ne[1]];
                    setMarkerBounds(prev => (markerBoundsChanged(prev, next) ? next : prev));
                }
            }
        }, []);

        const visibleIncidents = useMemo(() => {
            if (!incidents || !markerLayerVisibility.incidents) return [];
            return filterMarkersToBounds(incidents, markerBounds);
        }, [incidents, markerLayerVisibility.incidents, markerBounds]);

        const onOfferPinsVisibleRef = useRef(onOfferPinsVisible);
        onOfferPinsVisibleRef.current = onOfferPinsVisible;
        useEffect(() => {
            if (!offerPins?.length || !markerBounds) return;
            onOfferPinsVisibleRef.current?.(filterMarkersToBounds(offerPins, markerBounds));
        }, [offerPins, markerBounds]);

        const visibleRules = useMemo(() => {
            if (!rules || !markerLayerVisibility.rules) return [];
            return filterMarkersToBounds(rules, markerBounds);
        }, [rules, markerLayerVisibility.rules, markerBounds]);

        const cameraSuspendedRef = useRef(false);
        const cameraResumeUntilRef = useRef(0);
        const neutralizeStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
        const previewCameraRefreshedRef = useRef(false);
        const previewCameraRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
        const NAV_ZOOM = getAppConfig().navZoom;
        const lastSetZoom = useRef<number>(NAV_ZOOM);
        const [imagesLoaded, setImagesLoaded] = useState(false);
        const [renderKey, setRenderKey] = useState(0);
        const [homeCameraEpoch, setHomeCameraEpoch] = useState(0);
        const [homeCameraTarget, setHomeCameraTarget] = useState<{
            center: [number, number];
            zoom: number;
        } | null>(null);
        const [navCameraFree, setNavCameraFree] = useState(false);
        const lastFreeCameraRef = useRef<{ center: [number, number]; zoom: number } | null>(null);
        const navGraceUntilRef = useRef(0);
        const lastAnimatedProgrammaticAtRef = useRef(0);
        const lastRegionSnapshotRef = useRef<{
            center: [number, number];
            heading: number;
            zoom: number;
        } | null>(null);
        const pendingRecenterRef = useRef(false);
        const pendingFlyTo = useRef<{
            center: [number, number];
            zoom?: number;
            duration?: number;
            pitch?: number;
        } | null>(null);
        const lastFlyToAtRef = useRef(0);
        const flyToTokenRef = useRef(0);
        const lastRegionEventAtRef = useRef(0);
        const pendingStyleRestoreRef = useRef(false);
        const prevStyleKeyRef = useRef<string | null>(null);
        useEffect(() => {
            const styleKey = mapStyleState ? JSON.stringify(mapStyleState) : null;
            if (prevStyleKeyRef.current && styleKey && prevStyleKeyRef.current !== styleKey) {
                pendingStyleRestoreRef.current = true;
            }
            prevStyleKeyRef.current = styleKey;
        }, [mapStyleState]);
        const applyInitialCamera = useCallback(() => {
            if (!center || isNavigating || !cameraRef.current) return;

            cameraRef.current.setCamera({
                centerCoordinate: center,
                zoomLevel: zoom ?? 15,
                animationDuration: 0,
                animationMode: 'moveTo',
            });
            neutralizeCameraStopRef.current?.(200);
        }, [center, zoom, isNavigating]);

        const neutralizeCameraStopRef = useRef<((afterMs: number) => void) | null>(null);

        const applyFlyTo = useCallback((options: {
            center: [number, number];
            zoom?: number;
            duration?: number;
            pitch?: number;
            heading?: number;
        }) => {
            const cameraConfig = {
                centerCoordinate: options.center,
                zoomLevel: options.zoom,
                animationMode: 'easeTo' as const,
                animationDuration: options.duration ?? 1000,
                pitch: options.pitch ?? 0,
                // left alone unless asked: navigation rotates the map, and only the caller
                // knows whether the view should be levelled back to north-up
                ...(options.heading !== undefined && { heading: options.heading }),
            };
            if (cameraRef.current) {
                pendingFlyTo.current = null;
                lastFlyToAtRef.current = Date.now();
                markHomeCommand(options.center, options.zoom);
                cameraRef.current.setCamera(cameraConfig);
                const issuedAt = Date.now();
                const token = ++flyToTokenRef.current;
                setTimeout(() => {
                    if (
                        flyToTokenRef.current === token &&
                        cameraRef.current &&
                        lastRegionEventAtRef.current < issuedAt
                    ) {
                        markHomeCommand(options.center, options.zoom);
                        cameraRef.current.setCamera(cameraConfig);
                    }
                }, 300);
                // once the move has landed, drop the stored stop
                neutralizeCameraStopRef.current?.((options.duration ?? 1000) + 400);
            } else {
                pendingFlyTo.current = options;
            }
        }, [markHomeCommand]);

        const applyFitBounds = useCallback((options: {
            coords: [number, number][];
            padding?: { top?: number; right?: number; bottom?: number; left?: number };
            duration?: number;
        }) => {
            const { coords } = options;
            if (!coords.length) return;
            let minLng = coords[0][0], maxLng = coords[0][0];
            let minLat = coords[0][1], maxLat = coords[0][1];
            for (const [lng, lat] of coords) {
                if (lng < minLng) minLng = lng;
                if (lng > maxLng) maxLng = lng;
                if (lat < minLat) minLat = lat;
                if (lat > maxLat) maxLat = lat;
            }
            const ne: [number, number] = [maxLng, maxLat];
            const sw: [number, number] = [minLng, minLat];

            // never let padding eat the whole map, or the fit degenerates
            const mapH = mapHeightRef.current || 0;
            let top = options.padding?.top ?? 40;
            let bottom = options.padding?.bottom ?? 40;
            const left = options.padding?.left ?? 40;
            const right = options.padding?.right ?? 40;
            if (mapH > 0 && top + bottom > mapH * 0.7) {
                const scale = (mapH * 0.7) / (top + bottom);
                top *= scale;
                bottom *= scale;
            }
            const padding = [top, right, bottom, left];
            const duration = options.duration ?? 1000;

            const run = () => {
                if (!cameraRef.current) return false;
                pendingFlyTo.current = null;
                lastFlyToAtRef.current = Date.now();
                markHomeCommand([(minLng + maxLng) / 2, (minLat + maxLat) / 2]);
                cameraRef.current.fitBounds(ne, sw, padding, duration);
                return true;
            };

            if (!run()) {
                requestAnimationFrame(() => { run(); });
                return;
            }
            const issuedAt = Date.now();
            const token = ++flyToTokenRef.current;
            setTimeout(() => {
                if (
                    flyToTokenRef.current === token &&
                    cameraRef.current &&
                    lastRegionEventAtRef.current < issuedAt
                ) {
                    run();
                }
            }, 300);
            neutralizeCameraStopRef.current?.(duration + 400);
        }, [markHomeCommand]);

        const unlockNavCamera = useCallback((_reason: string) => {
            if (userHasZoomedOut.current) {
                return;
            }
            userHasZoomedOut.current = true;
            setNavCameraFree(true);
            onUserInteraction?.();
        }, [onUserInteraction]);

        const markAnimatedProgrammaticCamera = useCallback(() => {
            lastAnimatedProgrammaticAtRef.current = Date.now();
        }, []);

        const handleMapTouchForUnlock = useCallback(() => {
            if (!isNavigating) {
                if (externalCameraControl) {
                    homeFollowPausedRef.current = true;
                }
                return;
            }
            if (userHasZoomedOut.current || navCameraFree) return;
            const now = Date.now();
            if (now < navGraceUntilRef.current) return;
            unlockNavCamera('touch');
        }, [isNavigating, navCameraFree, unlockNavCamera, externalCameraControl]);

        const handleNavigationGestureUnlock = useCallback((e: any, source: string) => {
            if (!isNavigating || userHasZoomedOut.current || navCameraFree) return;

            const now = Date.now();
            if (now < navGraceUntilRef.current) return;

            const props = e.properties ?? {};

            const zoomLevel = props.zoomLevel ?? props.zoom;
            const heading = props.heading ?? 0;
            const coords = e.geometry?.coordinates;
            if (zoomLevel === undefined || !Array.isArray(coords) || coords.length < 2) return;

            const current = {
                center: [coords[0], coords[1]] as [number, number],
                heading,
                zoom: zoomLevel,
            };

            if (Math.abs(zoomLevel - NAV_ZOOM) > 0.2) {
                lastSetZoom.current = zoomLevel;
                lastFreeCameraRef.current = { center: current.center, zoom: zoomLevel };
                unlockNavCamera(`${source}-zoom`);
                return;
            }

            if (now - lastAnimatedProgrammaticAtRef.current < 1200) return;

            const prev = lastRegionSnapshotRef.current;

            lastRegionSnapshotRef.current = current;
            if (!prev) return;

            const headingDelta = angleDiff(current.heading, prev.heading);
            if (headingDelta > 10) {
                lastFreeCameraRef.current = {
                    center: current.center,
                    zoom: current.zoom,
                };
                unlockNavCamera(`${source}-rotate`);
                return;
            }

            const centerDrift = calculateDistance(
                prev.center[1],
                prev.center[0],
                current.center[1],
                current.center[0],
            );

            const zoomDeltaFromPrev = Math.abs(zoomLevel - prev.zoom);
            if (centerDrift > 3 && zoomDeltaFromPrev < 0.15) {
                lastFreeCameraRef.current = {
                    center: current.center,
                    zoom: current.zoom,
                };
                unlockNavCamera(`${source}-pan`);
            }
        }, [isNavigating, navCameraFree, unlockNavCamera]);

        const handleRegionWillChange = useCallback((e: any) => {
            const props = e.properties ?? {};
            if (
                !isNavigating &&
                externalCameraControl &&
                props.isUserInteraction === true &&
                props.animated !== true
            ) {
                homeFollowPausedRef.current = true;
            }

        }, [isNavigating, externalCameraControl]);

        const centerLng = center?.[0];
        const centerLat = center?.[1];
        const exploreCenterAppliedRef = useRef(false);
        useEffect(() => {
            if (isNavigating || !externalCameraControl) return;
            if (staticInitialCamera) return;
            if (centerLng == null || centerLat == null || !cameraRef.current) return;
            if (homeFollowPausedRef.current) return;

            const firstApply = !exploreCenterAppliedRef.current;
            exploreCenterAppliedRef.current = true;
            markHomeCommand([centerLng, centerLat], firstApply ? (zoom ?? 15) : undefined);
            cameraRef.current.setCamera({
                centerCoordinate: [centerLng, centerLat],
                ...(firstApply ? { zoomLevel: zoom ?? 15 } : {}),
                animationDuration: firstApply ? 0 : 500,
                animationMode: firstApply ? 'moveTo' : 'easeTo',
            });
            neutralizeCameraStopRef.current?.(firstApply ? 200 : 900);
        }, [centerLng, centerLat, isNavigating, externalCameraControl, staticInitialCamera]);

        useEffect(() => {
            if (isNavigating || !externalCameraControl) return;
            if (isHomeMap || freeCamera) return;
            if (!userLocation || !cameraRef.current) return;
            if (homeFollowPausedRef.current) return;

            const now = Date.now();
            if (now - lastHomeFollowPanAtRef.current < 400) return;

            const lastCenter = lastHomeFollowCenterRef.current;
            if (
                lastCenter &&
                calculateDistance(
                    lastCenter.lat,
                    lastCenter.lng,
                    userLocation.lat,
                    userLocation.lng,
                ) < HOME_FOLLOW_MIN_MOVE_METERS
            ) {
                return;
            }

            const cameraCenter = lastRegionCenterRef.current;
            if (
                cameraCenter &&
                calculateDistance(
                    cameraCenter[1],
                    cameraCenter[0],
                    userLocation.lat,
                    userLocation.lng,
                ) > HOME_FOLLOW_MAX_DRIFT_METERS
            ) {
                homeFollowPausedRef.current = true;
                return;
            }

            lastHomeFollowPanAtRef.current = now;
            lastHomeFollowCenterRef.current = { lat: userLocation.lat, lng: userLocation.lng };
            markHomeCommand([userLocation.lng, userLocation.lat]);

            cameraRef.current.setCamera({
                centerCoordinate: [userLocation.lng, userLocation.lat],
                animationDuration: 500,
                animationMode: 'easeTo',
            });
            neutralizeCameraStopRef.current?.(900);
        }, [userLocation?.lat, userLocation?.lng, isNavigating, externalCameraControl, isHomeMap, freeCamera]);

        const applyRecenterFlyTo = useCallback(() => {
            if (!cameraRef.current || !userLocation) return false;

            cameraRef.current.setCamera({
                centerCoordinate: [userLocation.lng, userLocation.lat],
                padding: { paddingTop: navCameraPaddingTop(mapHeightRef.current, navPuckFraction) },
                zoomLevel: NAV_ZOOM,
                heading: userHeading || 0,
                pitch: NAV_PITCH,

                animationDuration: 600,
                animationMode: 'flyTo',
            });
            markAnimatedProgrammaticCamera();
            cameraResumeUntilRef.current = Date.now() + 700;
            lastSetZoom.current = NAV_ZOOM;

            lastRegionSnapshotRef.current = null;
            return true;
        }, [userLocation, userHeading, markAnimatedProgrammaticCamera, navPuckFraction]);

        const moveCamera = useCallback((center: [number, number], heading: number) => {
            if (userHasZoomedOut.current) {
                cameraSuspendedRef.current = true;
                return;
            }
            if (!cameraRef.current) {
                return;
            }
            const now = Date.now();
            if (now < cameraResumeUntilRef.current) {
                return;
            }
            if (cameraSuspendedRef.current) {
                cameraSuspendedRef.current = false;
                cameraResumeUntilRef.current = now + 600;
                cameraRef.current.setCamera({
                    centerCoordinate: center,
                    padding: { paddingTop: navCameraPaddingTop(mapHeightRef.current, navPuckFraction) },
                    heading,
                    pitch: NAV_PITCH,
                    zoomLevel: NAV_ZOOM,
                    animationDuration: 600,
                    animationMode: 'flyTo',
                });
                markAnimatedProgrammaticCamera();
                lastSetZoom.current = NAV_ZOOM;
                return;
            }
            cameraRef.current.setCamera({
                centerCoordinate: center,
                padding: { paddingTop: navCameraPaddingTop(mapHeightRef.current, navPuckFraction) },
                heading,
                pitch: NAV_PITCH,
                animationDuration: 0,
                animationMode: 'moveTo',
            });
        }, [markAnimatedProgrammaticCamera, navPuckFraction]);

        useEffect(() => {
            if (!mapStyleState || !pendingFlyTo.current) return;

            const pending = pendingFlyTo.current;
            const frameId = requestAnimationFrame(() => {
                if (cameraRef.current && pendingFlyTo.current === pending) {
                    applyFlyTo(pending);
                }
            });

            return () => cancelAnimationFrame(frameId);
        }, [mapStyleState, applyFlyTo]);

        const showStaticPuck = !isNavigating && !routeOrigin && !!showUserLocationMarker;

        // Preload images on mount
        useEffect(() => {
            const preloadImages = async () => {
                try {
                    await Promise.all([
                        Image.prefetch(Image.resolveAssetSource(MAPPIN_IMAGE).uri),
                        Image.prefetch(Image.resolveAssetSource(PIN_NORMAL_IMAGE).uri),
                        Image.prefetch(Image.resolveAssetSource(RED_PIN_IMAGE).uri),
                        Image.prefetch(Image.resolveAssetSource(WAYPOINT_PIN_IMAGE).uri),
                        Image.prefetch(Image.resolveAssetSource(MINIBUS_SELECTED_IMAGE).uri),
                        ...Object.values(EXPLORE_IMAGES).map(img =>
                            Image.prefetch(Image.resolveAssetSource(img).uri)
                        ),
                    ]);
                    await new Promise(resolve => setTimeout(resolve, 100));
                    setImagesLoaded(true);
                    setTimeout(() => setRenderKey(prev => prev + 1), 50);
                } catch (error) {
                    console.warn('Failed to preload some images:', error);
                    setImagesLoaded(true);
                }
            };

            const fallbackTimeout = setTimeout(() => {
                if (!imagesLoaded) {
                    setImagesLoaded(true);
                }
            }, 1000);

            preloadImages();

            return () => clearTimeout(fallbackTimeout);
        }, []);

        useEffect(() => {

            if (imagesLoaded && (showUserLocationMarker || isNavigating)) {
                setRenderKey(prev => prev + 1);
                setTimeout(() => setRenderKey(prev => prev + 1), 100);
            }
        }, [imagesLoaded, showUserLocationMarker, isNavigating]);

        useEffect(() => {
            if (imagesLoaded && mapStyleState) {
                setRenderKey(prev => prev + 1);
                setTimeout(() => setRenderKey(prev => prev + 1), 100);
                setTimeout(() => setRenderKey(prev => prev + 1), 300);
            }
        }, [mapStyleState, imagesLoaded]);


        useEffect(() => {
            if (imagesLoaded && explorePlaces && explorePlaces.length > 0) {
                setRenderKey(prev => prev + 1);
                setTimeout(() => setRenderKey(prev => prev + 1), 100);
                setTimeout(() => setRenderKey(prev => prev + 1), 200);
            }
        }, [explorePlaces, exploreCategory, imagesLoaded]);

        // same as the explore markers: a PointAnnotation snapshots its view, so retake it once the pin image has drawn
        const offerPinsKey = offerPins?.map((pin) => pin.id).join('|') ?? '';
        useEffect(() => {
            if (!imagesLoaded || !offerPinsKey) return;
            setRenderKey(prev => prev + 1);
            const first = setTimeout(() => setRenderKey(prev => prev + 1), 100);
            const second = setTimeout(() => setRenderKey(prev => prev + 1), 200);
            return () => {
                clearTimeout(first);
                clearTimeout(second);
            };
        }, [offerPinsKey, imagesLoaded]);

        useEffect(() => {
            if (!imagesLoaded || !mapStyleState) return;
            const timer = setTimeout(() => setRenderKey(prev => prev + 1), 200);
            return () => clearTimeout(timer);
        }, [rules, visibleRules.length, markerLayerVisibility.rules, imagesLoaded, mapStyleState]);


        useEffect(() => {
            if (imagesLoaded && selectedLocation) {
                setRenderKey(prev => prev + 1);
                setTimeout(() => setRenderKey(prev => prev + 1), 100);
            }
        }, [selectedLocation, imagesLoaded]);

        useEffect(() => {
            if (selectedDestination) {
                const timer = setTimeout(() => setRenderKey(prev => prev + 1), 150);
                return () => clearTimeout(timer);
            }
        }, [selectedDestination]);

        useEffect(() => {
            if (routeOrigin) {
                const timer = setTimeout(() => setRenderKey(prev => prev + 1), 150);
                return () => clearTimeout(timer);
            }
        }, [routeOrigin]);

        useEffect(() => {
            if (imagesLoaded) {
                setRenderKey(prev => prev + 1);
            }
        }, [waypointMarkers]);

        const taxiStationsKey = useMemo(
            () => (taxiStations && taxiStations.length > 0
                ? taxiStations.map((s) => `${s.id}:${s.lat}:${s.lng}`).join(',')
                : null),
            [taxiStations]
        );
        const taxiStationsShape = useMemo(() => {
            if (!taxiStations || taxiStations.length === 0) return null;
            return {
                type: 'FeatureCollection' as const,
                features: taxiStations.map((station) => ({
                    type: 'Feature' as const,
                    properties: { name: station.name },
                    geometry: { type: 'Point' as const, coordinates: [station.lng, station.lat] },
                })),
            };
        }, [taxiStationsKey]);

        const stableUserLocation = useRef<[number, number] | null>(null);
        useEffect(() => {
            if (userLocation) {
                stableUserLocation.current = [userLocation.lng, userLocation.lat];
            }
        }, [userLocation?.lat, userLocation?.lng]);

        useLayoutEffect(() => {
            if (isNavigating && !hasStartedNavigating.current) {
                hasStartedNavigating.current = true;
                userHasZoomedOut.current = false;
                setNavCameraFree(false);
                cameraSuspendedRef.current = false;
                cameraResumeUntilRef.current = 0;

                navGraceUntilRef.current = Date.now() + 2500;
                lastSetZoom.current = NAV_ZOOM;
                lastRegionSnapshotRef.current = null;
                markAnimatedProgrammaticCamera();
                if (cameraRef.current && userLocation) {
                    cameraRef.current.setCamera({
                        centerCoordinate: [userLocation.lng, userLocation.lat],
                        padding: { paddingTop: navCameraPaddingTop(mapHeightRef.current, navPuckFraction) },
                        zoomLevel: NAV_ZOOM,
                        animationDuration: 500,
                        pitch: NAV_PITCH,
                        heading: userHeading || 0,
                        animationMode: 'flyTo',
                    });
                    markAnimatedProgrammaticCamera();
                }
            } else if (!isNavigating && hasStartedNavigating.current) {
                hasStartedNavigating.current = false;
                lastFreeCameraRef.current = null;
                lastRegionCenterRef.current = null;

                homeFollowPausedRef.current = false;
                lastHomeFollowCenterRef.current = null;
                commandedCenterRef.current = null;
                prevCommandedCenterRef.current = null;
                commandedZoomRef.current = null;
                lastKnownZoomRef.current = null;
                lastSettledCenterRef.current = null;
                pendingHomeResetRef.current = true;
                userHasZoomedOut.current = false;
                setNavCameraFree(false);
                navGraceUntilRef.current = 0;
                lastRegionSnapshotRef.current = null;
            }
        }, [isNavigating, userLocation, userHeading, markAnimatedProgrammaticCamera, navPuckFraction]);

        useEffect(() => {
            if (!pendingHomeResetRef.current) return;
            if (isNavigating || !externalCameraControl) return;
            if (!userLocation) return;

            const applyHomeReset = () => {
                if (!cameraRef.current || !pendingHomeResetRef.current) return false;
                pendingHomeResetRef.current = false;
                markHomeCommand([userLocation.lng, userLocation.lat], zoom ?? 15);
                lastHomeFollowCenterRef.current = { lat: userLocation.lat, lng: userLocation.lng };
                cameraRef.current.setCamera({
                    centerCoordinate: [userLocation.lng, userLocation.lat],
                    zoomLevel: zoom ?? 15,
                    heading: 0,
                    pitch: 0,
                    padding: { paddingTop: 0 },
                    animationDuration: 400,
                    animationMode: 'easeTo',
                });
                neutralizeCameraStopRef.current?.(800);
                return true;
            };

            if (applyHomeReset()) return;

            const frameId = requestAnimationFrame(() => {
                if (!applyHomeReset()) {
                    setTimeout(applyHomeReset, 150);
                }
            });
            return () => cancelAnimationFrame(frameId);
        }, [isNavigating, externalCameraControl, userLocation?.lat, userLocation?.lng, zoom]);

        useLayoutEffect(() => {
            if (!pendingRecenterRef.current || navCameraFree || !isNavigating) return;

            if (applyRecenterFlyTo()) {
                pendingRecenterRef.current = false;
                return;
            }

            const frameId = requestAnimationFrame(() => {
                if (pendingRecenterRef.current && applyRecenterFlyTo()) {
                    pendingRecenterRef.current = false;
                }
            });
            return () => cancelAnimationFrame(frameId);
        }, [navCameraFree, isNavigating, applyRecenterFlyTo]);

        const NAV_LINE_COLOR = '#4285F4';
        const defaultRouteStyle = {
            color: routeStyle?.color || '#1D4ED8',
            width: 9,
            navWidth: 16,
            opacity: routeStyle?.opacity || 0.8,
        };

        // the dash mode is baked into the data, not just the layer style: flipping only the
        // style leaves the already-painted line untouched until a camera change invalidates
        // the tile (which is why zooming out "fixes" it). changing the shape makes the source
        // re-upload and repaint immediately.
        const previewRouteShape = useMemo(() => {
            if (isNavigating || !routeGeoJSON || segmentedRoutes) return EMPTY_FEATURE_COLLECTION;
            return {
                ...routeGeoJSON,
                properties: {
                    ...(routeGeoJSON.properties ?? {}),
                    lineMode: routeStyle?.isDotted ? 'dotted' : 'solid',
                },
            };
        }, [isNavigating, routeGeoJSON, segmentedRoutes, routeStyle?.isDotted]);

        const congestionShapes = useMemo(() => {
            if (isNavigating || !routeGeoJSON || segmentedRoutes || routeStyle?.isDotted || !incidents?.length) return null;
            const coords: [number, number][] | undefined = routeGeoJSON.geometry?.coordinates;
            if (!coords || coords.length < 2) return null;
            const cum = buildCumulativeDistances(coords);
            const spans = computeCongestionSpans(coords, cum, incidents);
            return spans.length > 0 ? buildCongestionShapes(coords, cum, spans) : null;
        }, [isNavigating, routeGeoJSON, segmentedRoutes, routeStyle?.isDotted, incidents]);

        const hasAlternativeRoutes = !isNavigating
            && !segmentedRoutes
            && !routeStyle?.isDotted
            && Array.isArray(alternativeRoutesGeoJSON)
            && alternativeRoutesGeoJSON.length > 0;

        const alternativeRoutesShape = useMemo(() => (
            hasAlternativeRoutes
                ? {
                    type: 'FeatureCollection' as const,
                    features: alternativeRoutesGeoJSON!.map((alt: any, altIndex: number) => (
                        (alt?.type === 'FeatureCollection' ? alt.features ?? [] : [alt]).map((feature: any) => ({
                            ...feature,
                            properties: { ...(feature?.properties ?? {}), altIndex },
                        }))
                    )).flat(),
                }
                : EMPTY_FEATURE_COLLECTION
        ), [hasAlternativeRoutes, alternativeRoutesGeoJSON]);

        const neutralizeCameraStop = useCallback((afterMs: number) => {
            // navigation drives the camera every frame on purpose, so its stop is never stale
            if (isNavigating) return;
            if (neutralizeStopTimerRef.current) {
                clearTimeout(neutralizeStopTimerRef.current);
            }
            neutralizeStopTimerRef.current = setTimeout(() => {
                cameraRef.current?.setCamera({
                    animationDuration: 0,
                    animationMode: 'moveTo',
                });
            }, afterMs);
        }, [isNavigating]);

        useEffect(() => {
            neutralizeCameraStopRef.current = neutralizeCameraStop;
        }, [neutralizeCameraStop]);

        // themed replacement for MapLibre's native compass (which can't be styled)
        const compassRef = useRef<MapCompassRef>(null);
        const homeCompassSlot = useHomeCompassSlot();
        const [compassResetKey, setCompassResetKey] = useState(0);
        const resetNorth = useCallback(() => {
            if (cameraRef.current) {
                cameraRef.current.setCamera({
                    heading: 0,
                    animationDuration: 400,
                    animationMode: 'easeTo',
                });
                neutralizeCameraStop(800);
                return;
            }
            // no Camera mounted (free nav camera, pages without camera control):
            // mount a heading-only one just for this tap, then drop it
            setCompassResetKey(k => k + 1);
        }, [neutralizeCameraStop]);
        useEffect(() => {
            if (!compassResetKey) return;
            const timer = setTimeout(() => setCompassResetKey(0), 700);
            return () => clearTimeout(timer);
        }, [compassResetKey]);

        useEffect(() => () => {
            if (neutralizeStopTimerRef.current) {
                clearTimeout(neutralizeStopTimerRef.current);
            }
        }, []);
        const unstickPreviewCamera = useCallback(() => {
            homeFollowPausedRef.current = true;
            pendingFlyTo.current = null;
            flyToTokenRef.current += 1;

            const settledCenter = lastRegionCenterRef.current;
            const settledZoom = lastKnownZoomRef.current;
            const target = settledCenter && settledZoom !== null
                ? { center: settledCenter, zoom: settledZoom }
                : lastFreeCameraRef.current
                ?? (center ? { center, zoom: zoom ?? 15 } : null);

            if (!target || !cameraRef.current) return;

            markHomeCommand(target.center, target.zoom);
            cameraRef.current.setCamera({
                centerCoordinate: target.center,
                zoomLevel: target.zoom + PREVIEW_CAMERA_WAKE_ZOOM_NUDGE,
                animationDuration: 0,
                animationMode: 'moveTo',
            });

            requestAnimationFrame(() => {
                markHomeCommand(target.center, target.zoom);
                lastFreeCameraRef.current = target;
                cameraRef.current?.setCamera({
                    centerCoordinate: target.center,
                    zoomLevel: target.zoom,
                    animationDuration: 250,
                    animationMode: 'easeTo',
                });
                neutralizeCameraStopRef.current?.(500);
            });
        }, [markHomeCommand, center, zoom]);

        const rebuildCameraInPlace = useCallback(() => {
            homeFollowPausedRef.current = true;
            pendingFlyTo.current = null;
            flyToTokenRef.current += 1;

            const settledCenter = lastRegionCenterRef.current;
            const settledZoom = lastKnownZoomRef.current;
            const target = settledCenter && settledZoom !== null
                ? { center: settledCenter, zoom: settledZoom }
                : lastFreeCameraRef.current
                ?? (center ? { center, zoom: zoom ?? 15 } : null);

            if (target) {
                lastFreeCameraRef.current = target;
                setHomeCameraTarget(target);
                markHomeCommand(target.center, target.zoom);
            }

            setHomeCameraEpoch((current) => current + 1);

            if (target) {
                requestAnimationFrame(() => {
                    cameraRef.current?.setCamera({
                        centerCoordinate: target.center,
                        zoomLevel: target.zoom,
                        animationDuration: 0,
                        animationMode: 'moveTo',
                    });
                    neutralizeCameraStopRef.current?.(300);
                });
            }
        }, [markHomeCommand, center, zoom]);

        useImperativeHandle(ref, () => ({
            flyTo: (options: any) => {
                applyFlyTo(options);
            },
            fitBounds: applyFitBounds,
            refreshCamera: rebuildCameraInPlace,
            recenterOnce: (options: { center: [number, number]; zoom?: number; duration?: number }) => {
                homeFollowPausedRef.current = true;
                pendingFlyTo.current = null;
                flyToTokenRef.current += 1;
                lastFreeCameraRef.current = {
                    center: options.center,
                    zoom: options.zoom ?? lastKnownZoomRef.current ?? (zoom ?? 15),
                };
                if (options.duration && options.duration > 0 && cameraRef.current) {
                    markHomeCommand(options.center, lastFreeCameraRef.current.zoom);
                    cameraRef.current.setCamera({
                        centerCoordinate: options.center,
                        zoomLevel: lastFreeCameraRef.current.zoom,
                        animationDuration: options.duration,
                        animationMode: 'easeTo',
                    });
                    neutralizeCameraStopRef.current?.(options.duration + 200);
                    return;
                }
                setHomeCameraTarget(lastFreeCameraRef.current);
                markHomeCommand(options.center, options.zoom);
                setHomeCameraEpoch((current) => current + 1);
            },
            resumeFollow: () => {
                homeFollowPausedRef.current = false;
                lastHomeFollowCenterRef.current = null;

                lastRegionCenterRef.current = null;
                commandedCenterRef.current = null;
                prevCommandedCenterRef.current = null;
                commandedZoomRef.current = null;
                lastSettledCenterRef.current = null;
            },
            recenterNavigation: () => {
                userHasZoomedOut.current = false;
                cameraSuspendedRef.current = false;
                cameraResumeUntilRef.current = 0;
                navGraceUntilRef.current = Date.now() + 1500;
                lastSetZoom.current = NAV_ZOOM;

                lastRegionSnapshotRef.current = null;
                markAnimatedProgrammaticCamera();
                pendingRecenterRef.current = true;
                setNavCameraFree(false);
            },
            addImageMarker: () => ({ marker: {} }),
            addMarker: () => ({}),
            clearMarkers: () => { },
            getMarkers: () => [],

            queryRoadFeatures: async () => {
                const layers = (mapStyleState?.layers ?? []) as { id: string; type: string; 'source-layer'?: string }[];
                const roadLayers = layers.filter(layer => layer.type === 'line' &&
                    ['transportation', 'road', 'roads'].includes(layer['source-layer'] ?? '')).map(layer => layer.id);
                if (!mapViewRef.current || roadLayers.length === 0) return [];
                const { width, height } = Dimensions.get('window');

                const bounds: GeoJSON.BBox = Platform.OS === 'ios' ? [height, width, 0, 0] : [0, width, height, 0];
                const result = await mapViewRef.current.queryRenderedFeaturesInRect(bounds, undefined, roadLayers);
                return result.features;
            },
            getMapInstance: () => mapViewRef.current,
            startFence: () => { },
            addFencePoint: () => { },
            closeFence: () => { },
            clearFence: () => { },
            clearAllFences: () => { },
            getFences: () => [],
            getFencePoints: () => [],

            isDrawingFence: () => false,
            addPath: () => { },
            clearPaths: () => { },

            addClusteredMarker: () => { },
            clearClusteredMarkers: () => { },
            updateClustering: () => { },
            setClusteringEnabled: () => { },
            setClusterImage: () => { },
            geocode: async () => [],
            reverseGeocode: async () => [],
            getDirections: async () => null,

            convertDirectionsToNavigationRoute: () => null,
            displayRoute: () => { },
            clearRoute: () => { },
            getCurrentRoute: () => null,
            getRouteSummary: () => null,
            updateRouteStyle: () => { },
            startNavigation: () => { },
            stopNavigation: () => { },
            updateNavigationPosition: () => { },
            getNavigationState: () => null,
            isNavigating: () => false,
        }), [applyFlyTo, applyFitBounds, markAnimatedProgrammaticCamera, markHomeCommand, rebuildCameraInPlace, NAV_ZOOM, zoom, mapStyleState]);

        // style download failures (usually no internet): a card with Try again instead of a raw alert,
        // plus automatic retries (backoff, and when the app comes back to the foreground)
        const [styleFailed, setStyleFailed] = useState(false);
        const [styleLoading, setStyleLoading] = useState(false);
        const [styleAttempt, setStyleAttempt] = useState(0);
        const styleRetriesRef = useRef(0);
        const retryStyle = useCallback(() => setStyleAttempt((n) => n + 1), []);

        useEffect(() => {
            if (!styleFailed) {
                styleRetriesRef.current = 0;
                return;
            }
            const delay = Math.min(30_000, 5_000 * 2 ** styleRetriesRef.current);
            const timer = setTimeout(() => {
                styleRetriesRef.current += 1;
                retryStyle();
            }, delay);
            const subscription = AppState.addEventListener('change', (state) => {
                if (state === 'active') retryStyle();
            });
            return () => {
                clearTimeout(timer);
                subscription.remove();
            };
        }, [styleFailed, styleAttempt, retryStyle]);

        useEffect(() => {
            if (mapStyleJson) {
                setMapStyleState(ensureStyleBackgroundLayer(mapStyleJson as Record<string, any>, isDark));
                setStyleFailed(false);
                return;
            }

            let cancelled = false;
            async function processStyle() {
                setStyleLoading(true);
                try {
                    let styleJson: any;

                    if (mapStyleUrl) {
                        const response = await fetch(mapStyleUrl);
                        if (!response.ok) throw new Error(`Failed to fetch style JSON: ${response.status}`);
                        styleJson = await response.json();
                    } else {
                        const defaultStyleUrl = `https://tiles.gebeta.app/styles/standard/style.json?device=mobile&apiKey=${apiKey}`;
                        const response = await fetch(defaultStyleUrl);
                        if (!response.ok) throw new Error(`Failed to fetch default style JSON: ${response.status}`);
                        styleJson = await response.json();
                    }

                    if (styleJson.sources) {
                        for (const sourceKey of Object.keys(styleJson.sources)) {
                            const source = styleJson.sources[sourceKey];
                            if (Array.isArray(source.tiles)) {
                                source.tiles = source.tiles.map((rawTileUrl: string) => {
                                    const tileUrl = rawTileUrl.replace('~~TILE_ENDPOINT~~', 'https://tiles.gebeta.app/tiles');
                                    const separator = tileUrl.includes('?') ? '&' : '?';
                                    return `${tileUrl}${separator}apiKey=${apiKey}`;
                                });
                            }
                        }
                    }

                    if (cancelled) return;
                    setMapStyleState(ensureStyleBackgroundLayer(styleJson, isDark));
                    setStyleFailed(false);
                } catch (error) {
                    if (cancelled) return;
                    // a map that already has a style keeps it (e.g. a failed theme switch); the card only shows on a blank map
                    console.warn("Error loading style JSON:", error);
                    setStyleFailed(true);
                } finally {
                    if (!cancelled) setStyleLoading(false);
                }
            }

            processStyle();
            return () => {
                cancelled = true;
            };
        }, [apiKey, mapStyleUrl, mapStyleJson, isDark, styleAttempt]);

        useLayoutEffect(() => {
            if (!center || isNavigating || !mapStyleState || externalCameraControl) return;

            applyInitialCamera();
            const frameId = requestAnimationFrame(applyInitialCamera);
            const retryId = setTimeout(applyInitialCamera, 150);

            return () => {
                cancelAnimationFrame(frameId);
                clearTimeout(retryId);
            };
        }, [center?.[0], center?.[1], zoom, isNavigating, mapStyleState, applyInitialCamera, externalCameraControl]);

        const handleStyleLoad = useCallback(() => {
            const settledCenter = lastRegionCenterRef.current;
            const settledZoom = lastKnownZoomRef.current;
            if (
                externalCameraControl &&
                pendingStyleRestoreRef.current &&
                settledCenter &&
                settledZoom !== null &&
                Date.now() - lastFlyToAtRef.current > 2500
            ) {
                markHomeCommand(settledCenter, settledZoom);
                cameraRef.current?.setCamera({
                    centerCoordinate: settledCenter,
                    zoomLevel: settledZoom,
                    animationDuration: 0,
                    animationMode: 'moveTo',
                });
                neutralizeCameraStopRef.current?.(200);
            }
            pendingStyleRestoreRef.current = false;
        }, [externalCameraControl, markHomeCommand]);

        const handleMapLoad = useCallback(() => {
            if (!externalCameraControl) {
                applyInitialCamera();
            }
            if (pendingFlyTo.current) {
                applyFlyTo(pendingFlyTo.current);
            }
            onMapLoaded?.();

            if (externalCameraControl && staticInitialCamera && !previewCameraRefreshedRef.current) {
                previewCameraRefreshedRef.current = true;
                if (previewCameraRefreshTimerRef.current) {
                    clearTimeout(previewCameraRefreshTimerRef.current);
                }
                previewCameraRefreshTimerRef.current = setTimeout(unstickPreviewCamera, 300);
            }

            if (userLocation && showUserLocationMarker && !isNavigating && !routeOrigin) {
                setRenderKey(prev => prev + 1);
                setTimeout(() => setRenderKey(prev => prev + 1), 100);
                setTimeout(() => setRenderKey(prev => prev + 1), 300);
            }
        }, [
            externalCameraControl,
            applyInitialCamera,
            applyFlyTo,
            onMapLoaded,
            userLocation,
            showUserLocationMarker,
            isNavigating,
            routeOrigin,
            staticInitialCamera,
            unstickPreviewCamera,
        ]);

        useEffect(() => () => {
            if (previewCameraRefreshTimerRef.current) {
                clearTimeout(previewCameraRefreshTimerRef.current);
            }
        }, []);

        const showFollowCamera = isNavigating && !navCameraFree;
        const showExploreCamera = !isNavigating && externalCameraControl;
        const cameraDefaultCenter = useMemo<[number, number] | undefined>(
            () => centerLng == null || centerLat == null ? undefined : [centerLng, centerLat],
            [centerLng, centerLat],
        );
        const exploreCameraTarget = homeCameraTarget || lastFreeCameraRef.current;
        const exploreCameraDefaultSettings = useMemo(() => ({
            centerCoordinate: showExploreCamera && exploreCameraTarget
                ? exploreCameraTarget.center
                : cameraDefaultCenter,
            zoomLevel: exploreCameraTarget?.zoom ?? (zoom ?? 15),
        }), [
            cameraDefaultCenter,
            zoom,
            showExploreCamera,
            exploreCameraTarget,
        ]);
        const followCameraDefaultSettings = useMemo(() => ({
            centerCoordinate: cameraDefaultCenter,
            zoomLevel: NAV_ZOOM,
            pitch: NAV_PITCH,
            heading: userHeading || 0,
        }), [
            cameraDefaultCenter,
            NAV_ZOOM,
            userHeading,
        ]);
        const cameraDefaultSettings = showFollowCamera
            ? followCameraDefaultSettings
            : exploreCameraDefaultSettings;

        useEffect(() => {
            if (!homeCameraTarget) return;
            const frameId = requestAnimationFrame(() => setHomeCameraTarget(null));
            return () => cancelAnimationFrame(frameId);
        }, [homeCameraTarget]);


        if (!mapStyleState || !center) {
            return (
                <View style={[styles.container, { backgroundColor: getTileLoadingBackground(isDark) }]} />
            );
        }

        return (
            <View style={styles.container}>
                <View
                    style={[styles.mapSurface, { backgroundColor: getTileLoadingBackground(isDark) }]}
                    onLayout={(e) => {
                        const h = e.nativeEvent.layout.height;
                        mapHeightRef.current = h;
                        setMapHeight(h);
                    }}
                >
                    <MapGlassTarget style={styles.mapSurface}>
                    <MapLibreGL.MapView
                        ref={mapViewRef}
                        surfaceView={Platform.OS === 'android' && (Platform.Version < 31 || (NAV_SURFACE_VIEW && !!isNavigating))}
                        {...(NAV_MAP_FPS ? { preferredFramesPerSecond: isNavigating ? NAV_MAP_FPS : 60 } : {})}
                        style={styles.mapSurface}
                        mapStyle={mapStyleState}
                        attributionEnabled={false}
                        logoEnabled={false}
                        compassEnabled={false}
                        scrollEnabled={true}
                        zoomEnabled={true}
                        rotateEnabled={true}
                        pitchEnabled={true}
                        {...({ onTouchStart: handleMapTouchForUnlock } as Record<string, unknown>)}
                        onRegionWillChange={handleRegionWillChange}
                        onPress={async (e) => {
                            const coords = (e.geometry as any)?.coordinates;
                            if (!coords) return;
                            const screenPointX = (e.properties as any)?.screenPointX;
                            const screenPointY = (e.properties as any)?.screenPointY;
                            if (hasAlternativeRoutes && onAlternativeRoutePress && mapViewRef.current && typeof screenPointX === 'number' && typeof screenPointY === 'number') {
                                try {
                                    const r = ROUTE_TAP_RADIUS;
                                    const hit = await mapViewRef.current.queryRenderedFeaturesInRect(
                                        [screenPointY - r, screenPointX + r, screenPointY + r, screenPointX - r],
                                        undefined,
                                        ['route-alternative-layer']
                                    );
                                    const altIndex = Number(hit?.features?.[0]?.properties?.altIndex);
                                    if (Number.isInteger(altIndex)) {
                                        onAlternativeRoutePress(altIndex);
                                        return;
                                    }
                                } catch {
                                }
                            }
                            if (!onMapClick) return;
                            let features: any[] = [];
                            if (
                                mapViewRef.current &&
                                typeof screenPointX === 'number' &&
                                typeof screenPointY === 'number'
                            ) {
                                try {
                                    const fc = await mapViewRef.current.queryRenderedFeaturesAtPoint(
                                        [screenPointX, screenPointY],
                                        undefined,
                                        []
                                    );
                                    features = fc?.features ?? [];
                                } catch {
                                }
                            }

                            onMapClick([coords[0], coords[1]], { ...e, features });
                        }}
                        onLongPress={(e) => {
                            const coords = (e.geometry as any)?.coordinates;
                            if (!coords || !onMapLongPress) return;
                            onMapLongPress([coords[0], coords[1]], e);
                        }}
                        onRegionIsChanging={(e: any) => {
                            lastRegionEventAtRef.current = Date.now();
                            compassRef.current?.setHeading(e.properties?.heading ?? 0);
                            const c = e.geometry?.coordinates;
                            if (Array.isArray(c)) {
                                lastRegionCenterRef.current = [c[0], c[1]];
                            }
                            const zoomLevel = e.properties?.zoomLevel ?? e.properties?.zoom;

                            if (isNavigating && navCameraFree) {
                                if (Array.isArray(c) && zoomLevel !== undefined) {
                                    lastFreeCameraRef.current = { center: [c[0], c[1]], zoom: zoomLevel };
                                }
                                return;
                            }

                            if (!isNavigating && externalCameraControl) {
                                if (
                                    Array.isArray(c) &&
                                    zoomLevel !== undefined &&
                                    Date.now() - lastFlyToAtRef.current > 2500
                                ) {
                                    lastFreeCameraRef.current = { center: [c[0], c[1]], zoom: zoomLevel };
                                }
                            }

                            if (isNavigating && !navCameraFree) {
                                handleNavigationGestureUnlock(e, 'region-is-changing');
                            }
                        }}
                        onRegionDidChange={(e: any) => {
                            updateMarkerViewport(e);
                            compassRef.current?.setHeading(e.properties?.heading ?? 0);

                            const centerCoords = e.geometry?.coordinates;
                            if (Array.isArray(centerCoords)) {
                                lastRegionCenterRef.current = [centerCoords[0], centerCoords[1]];
                                onRegionCenterChange?.([centerCoords[0], centerCoords[1]]);
                            }

                            if (isNavigating || !externalCameraControl) return;

                            const props = e.properties;
                            const zoomLevel = props?.zoomLevel ?? props?.zoom;

                            if (Array.isArray(centerCoords) && zoomLevel !== undefined) {
                                const accepted = ([
                                    commandedCenterRef.current,
                                    prevCommandedCenterRef.current,
                                ].filter(Boolean) as [number, number][]);
                                if (accepted.length === 0 && lastSettledCenterRef.current) {
                                    accepted.push(lastSettledCenterRef.current);
                                }
                                if (accepted.length > 0) {
                                    const metersPerPixel =
                                        (156543.03392 *
                                            Math.cos((centerCoords[1] * Math.PI) / 180)) /
                                        Math.pow(2, zoomLevel);
                                    const offsetPixels = Math.min(
                                        ...accepted.map((commanded) =>
                                            calculateDistance(
                                                commanded[1],
                                                commanded[0],
                                                centerCoords[1],
                                                centerCoords[0],
                                            ) / metersPerPixel,
                                        ),
                                    );
                                    if (offsetPixels > HOME_PAN_PIXEL_TOLERANCE) {
                                        homeFollowPausedRef.current = true;
                                    }
                                }

                                const expectedZoom =
                                    commandedZoomRef.current ?? lastKnownZoomRef.current;
                                if (
                                    expectedZoom !== null &&
                                    Math.abs(zoomLevel - expectedZoom) > HOME_ZOOM_TOLERANCE
                                ) {
                                    homeFollowPausedRef.current = true;
                                }
                                lastKnownZoomRef.current = zoomLevel;
                                commandedZoomRef.current = null;
                                lastSettledCenterRef.current = [centerCoords[0], centerCoords[1]];
                            }

                            if (Date.now() - lastFlyToAtRef.current < 2500) return;

                            if (Array.isArray(centerCoords) && zoomLevel !== undefined) {
                                lastFreeCameraRef.current = {
                                    center: [centerCoords[0], centerCoords[1]],
                                    zoom: zoomLevel,
                                };
                                if (props?.isUserInteraction === true) {
                                    neutralizeCameraStop(0);
                                }
                            }
                        }}
                        onDidFinishLoadingMap={handleMapLoad}
                        onDidFinishLoadingStyle={handleStyleLoad}
                    >
                        {(showFollowCamera || showExploreCamera) && (
                            <MapLibreGL.Camera
                                key={showFollowCamera
                                    ? 'nav-follow-camera'
                                    : `explore-camera-${homeCameraEpoch}`}
                                ref={cameraRef}
                                maxBounds={undefined}
                                maxZoomLevel={MAX_MAP_ZOOM}
                                followUserLocation={isHomeMap || freeCamera ? false : undefined}
                                defaultSettings={cameraDefaultSettings}
                            />
                        )}

                        {!!compassResetKey && !(showFollowCamera || showExploreCamera) && (
                            <MapLibreGL.Camera
                                key={`compass-reset-${compassResetKey}`}
                                maxZoomLevel={MAX_MAP_ZOOM}
                                heading={0}
                                animationDuration={400}
                                animationMode="easeTo"
                            />
                        )}

                        <MapLibreGL.Images images={{ ...NAV_MARKER_MAP_IMAGES, navArrowHead: NAV_ARROWHEAD_IMAGE, taxiStation: TAXI_MARKER_IMAGE, homeHeadingBeam: HOME_HEADING_BEAM_IMAGE }} />


                        {!(isNavigating && isTaxiNavigation) && segmentedRoutes && segmentedRoutes.length > 0 && segmentedRoutes.map((route) => {
                            if (route.geoJSON.geometry.coordinates.length === 0) return null;
                            const isCurrentSegment = currentTaxiSegmentIndex === route.segmentIndex;
                            const lineStyle: any = {
                                lineColor: route.isWalking ? colors.route.walking : routeColor.main,
                                lineWidth: route.isWalking ? 6 : 7,
                                lineOpacity: isCurrentSegment ? 1 : 0.7,
                                lineCap: 'round',
                                lineJoin: 'round',
                            };
                            if (route.isWalking) {
                                lineStyle.lineDasharray = WALK_DASH_PATTERN;
                            }
                            return (
                                <MapLibreGL.ShapeSource
                                    key={`segment-static-${routeEpoch}-${route.segmentIndex}-${route.isWalking ? foregroundEpoch : 0}`}
                                    id={`segment-${route.segmentIndex}-source`}
                                    shape={route.geoJSON}
                                >
                                    <MapLibreGL.LineLayer
                                        id={`segment-${route.segmentIndex}-layer`}
                                        style={lineStyle}
                                    />
                                </MapLibreGL.ShapeSource>
                            );
                        })}


                        <MapLibreGL.ShapeSource
                            id="route-alternative-source"
                            shape={alternativeRoutesShape}
                        >
                            <MapLibreGL.LineLayer
                                id="route-alternative-layer"
                                style={{
                                    lineColor: routeColor.alternative,
                                    lineWidth: 5,
                                    lineOpacity: 0.85,
                                    lineCap: 'round',
                                    lineJoin: 'round',
                                }}
                            />
                        </MapLibreGL.ShapeSource>

                        <MapLibreGL.ShapeSource
                            key={`route-preview-source-${routeStyle?.isDotted ? 'dotted' : 'solid'}`}
                            id={`route-preview-source-${routeStyle?.isDotted ? 'dotted' : 'solid'}`}
                            shape={previewRouteShape}
                        >
                            <MapLibreGL.LineLayer
                                key={`route-preview-layer-${routeStyle?.isDotted ? 'dotted' : 'solid'}`}
                                id={`route-preview-layer-${routeStyle?.isDotted ? 'dotted' : 'solid'}`}
                                style={{
                                    lineColor: defaultRouteStyle.color,
                                    lineWidth: routeStyle?.isDotted ? 6 : defaultRouteStyle.width,
                                    lineOpacity: activeSegmentGeoJSON ? 0.35 : (routeStyle?.isDotted ? 1 : defaultRouteStyle.opacity),
                                    lineCap: 'round',
                                    lineJoin: 'round',
                                    ...(routeStyle?.isDotted
                                        ? { lineDasharray: WALK_DASH_PATTERN }
                                        : { lineDasharray: [1, 0] }),
                                }}
                            />
                        </MapLibreGL.ShapeSource>

                        {CONGESTION_LEVELS_BY_RANK.map((level) => (
                            // keyed like the preview layer so a remount of that layer can't land on top of this one
                            <MapLibreGL.ShapeSource
                                key={`route-congestion-${level}-source-${routeStyle?.isDotted ? 'dotted' : 'solid'}`}
                                id={`route-congestion-${level}-source`}
                                shape={congestionShapes?.[level] ?? EMPTY_FEATURE_COLLECTION}
                                lineMetrics
                            >
                                {congestionLayers('route-congestion', level, {
                                    lineWidth: defaultRouteStyle.width,
                                    lineOpacity: activeSegmentGeoJSON ? 0.35 : 1,
                                })}
                            </MapLibreGL.ShapeSource>
                        ))}

                        {!isNavigating && activeSegmentGeoJSON && (
                            <MapLibreGL.ShapeSource
                                key="route-active-segment-source"
                                id="route-active-segment-source"
                                shape={activeSegmentGeoJSON}
                            >
                                <MapLibreGL.LineLayer
                                    id="route-active-segment-layer"
                                    style={{
                                        lineColor: '#2563EB',
                                        lineWidth: 10,
                                        lineOpacity: 1,
                                        lineCap: 'round',
                                        lineJoin: 'round',
                                    }}
                                />
                            </MapLibreGL.ShapeSource>
                        )}

                        {!isNavigating && previewStepLocation && imagesLoaded && (
                            <MapLibreGL.PointAnnotation
                                key={`preview-step-${previewStepLocation.lng}-${previewStepLocation.lat}-${renderKey}`}
                                id="preview-step-marker"
                                coordinate={[previewStepLocation.lng, previewStepLocation.lat]}
                                anchor={{ x: 0.5, y: 0.5 }}
                            >
                                <View style={{
                                    width: 20,
                                    height: 20,
                                    borderRadius: 10,
                                    backgroundColor: '#2563EB',
                                    borderWidth: 3,
                                    borderColor: '#FFFFFF',
                                    shadowColor: '#000',
                                    shadowOffset: { width: 0, height: 2 },
                                    shadowOpacity: 0.3,
                                    shadowRadius: 4,
                                    elevation: 6,
                                }} />
                            </MapLibreGL.PointAnnotation>
                        )}

                        {taxiRouteSegments && taxiRouteSegments.map((segment, index) => {
                            const taxiRouteGeoJSON = {
                                type: 'Feature' as const,
                                properties: {},
                                geometry: {
                                    type: 'LineString' as const,
                                    coordinates: segment.coordinates
                                }
                            };
                            return (
                                <MapLibreGL.ShapeSource
                                    key={`taxi-segment-${index}`}
                                    id={`taxi-segment-${index}-source`}
                                    shape={taxiRouteGeoJSON}
                                >
                                    <MapLibreGL.LineLayer
                                        id={`taxi-segment-${index}-layer`}
                                        style={{
                                            lineColor: routeColor.main,
                                            lineWidth: 6,
                                            lineOpacity: 0.8,
                                            lineCap: 'round',
                                            lineJoin: 'round',
                                        }}
                                    />
                                </MapLibreGL.ShapeSource>
                            );
                        })}

                        {taxiWalkRoutes && taxiWalkRoutes.map((route, index) => {
                            try {
                                const mapCoords = route.coordinates
                                    ?? decodePolyline(route.polyline, 6).map(([lat, lng]) => [lng, lat] as [number, number]);

                                if (mapCoords.length < 2) return null;


                                const color = isTaxiNavigation ? '#3B82F6' : colors.route.walking;

                                const walkGeoJSON = {
                                    type: 'Feature' as const,
                                    properties: {},
                                    geometry: {
                                        type: 'LineString' as const,
                                        coordinates: mapCoords
                                    }
                                };
                                return (
                                    <MapLibreGL.ShapeSource
                                        key={`taxi-walk-${route.type}-${index}-${foregroundEpoch}`}
                                        id={`taxi-walk-${route.type}-${index}-source`}
                                        shape={walkGeoJSON}
                                    >
                                        <MapLibreGL.LineLayer
                                            id={`taxi-walk-${route.type}-${index}-layer`}
                                            style={{
                                                lineColor: color,
                                                lineWidth: isTaxiNavigation ? 4 : 6,
                                                lineOpacity: 1,
                                                lineDasharray: WALK_DASH_PATTERN,
                                                lineCap: 'round',
                                                lineJoin: 'round',
                                            }}
                                        />
                                    </MapLibreGL.ShapeSource>
                                );
                            } catch (error) {
                                console.error(`[GebetaMap] Error decoding ${route.type} walk route:`, error);
                                return null;
                            }
                        })}

                        {routeGeoJSON && selectedDestination && (() => {
                            const routeCoords = routeGeoJSON.geometry.coordinates;
                            const lastRoutePoint = routeCoords[routeCoords.length - 1];
                            const destinationPoint = [selectedDestination.longitude, selectedDestination.latitude];

                            const walkingPathGeoJSON = {
                                type: 'Feature' as const,
                                properties: {},
                                geometry: {
                                    type: 'LineString' as const,
                                    coordinates: [lastRoutePoint, destinationPoint]
                                }
                            };

                            return (
                                <MapLibreGL.ShapeSource
                                    key="walking-path"
                                    id="walking-path-source"
                                    shape={walkingPathGeoJSON}
                                >
                                    <MapLibreGL.LineLayer
                                        id="walking-path-layer"
                                        style={{
                                            lineColor: isNavigating ? '#888888' : '#666666',
                                            lineWidth: isNavigating ? 5 : 4,
                                            lineOpacity: isNavigating ? 0.8 : 0.7,
                                            lineDasharray: [0.5, 2],
                                            lineCap: 'round',
                                        }}
                                    />
                                </MapLibreGL.ShapeSource>
                            );
                        })()}

                        {/* bounding box for neighborhood */}
                        {boundingBox && (() => {
                            const boxGeoJSON = {
                                type: 'Feature' as const,
                                properties: {},
                                geometry: {
                                    type: 'Polygon' as const,
                                    coordinates: [[
                                        [boundingBox.west, boundingBox.north],
                                        [boundingBox.east, boundingBox.north],
                                        [boundingBox.east, boundingBox.south],
                                        [boundingBox.west, boundingBox.south],
                                        [boundingBox.west, boundingBox.north],
                                    ]]
                                }
                            };

                            return (
                                <MapLibreGL.ShapeSource
                                    key="bounding-box"
                                    id="bounding-box-source"
                                    shape={boxGeoJSON}
                                >
                                    <MapLibreGL.FillLayer
                                        id="bounding-box-fill"
                                        style={{
                                            fillColor: colors.primary.main,
                                            fillOpacity: 0.15,
                                        }}
                                    />
                                    <MapLibreGL.LineLayer
                                        id="bounding-box-line"
                                        style={{
                                            lineColor: colors.primary.main,
                                            lineWidth: 2,
                                            lineOpacity: 1,
                                        }}
                                    />
                                </MapLibreGL.ShapeSource>
                            );
                        })()}

                        {hasAlternativeRoutes && routeTimeLabels?.map((item, i) => (
                            <MapLibreGL.MarkerView
                                key={`route-time-label-${i}`}
                                id={`route-time-label-${i}`}
                                coordinate={item.coordinate}
                                anchor={{ x: 0.5, y: 1 }}
                                allowOverlap
                            >
                                <View collapsable={false} pointerEvents="box-none" style={{ width: 120, height: 44, alignItems: 'center', justifyContent: 'flex-end' }}>
                                    <TouchableOpacity
                                        activeOpacity={0.7}
                                        disabled={item.isPrimary || item.altIndex == null || !onAlternativeRoutePress}
                                        onPress={() => item.altIndex != null && onAlternativeRoutePress?.(item.altIndex)}
                                        hitSlop={8}
                                        style={{
                                            backgroundColor: '#FFFFFF',
                                            paddingHorizontal: 10,
                                            paddingVertical: 5,
                                            borderRadius: 14,
                                            borderWidth: 1,
                                            borderColor: item.isPrimary ? routeColor.main : '#D1D5DB',
                                            shadowColor: '#000',
                                            shadowOpacity: 0.2,
                                            shadowRadius: 4,
                                            shadowOffset: { width: 0, height: 1 },
                                            elevation: 3,
                                        }}
                                    >
                                        <Text
                                            style={{
                                                color: '#374151',
                                                fontSize: 12,
                                                fontWeight: '700',
                                            }}
                                            numberOfLines={1}
                                        >
                                            {item.label}
                                        </Text>
                                    </TouchableOpacity>
                                    <View
                                        style={{
                                            width: 0,
                                            height: 0,
                                            borderLeftWidth: 5,
                                            borderRightWidth: 5,
                                            borderTopWidth: 6,
                                            borderLeftColor: 'transparent',
                                            borderRightColor: 'transparent',
                                            borderTopColor: item.isPrimary ? routeColor.main : '#D1D5DB',
                                            marginTop: -1,
                                        }}
                                    />
                                </View>
                            </MapLibreGL.MarkerView>
                        ))}

                        <AnimatedNavLayer
                            userLocation={userLocation ?? null}
                            isNavigating={!!isNavigating}
                            routeGeoJSON={routeGeoJSON ?? null}
                            routeLineStyle={{
                                lineColor: NAV_LINE_COLOR,
                                lineWidth: routeStyle?.isDotted ? 6 : defaultRouteStyle.navWidth,
                                lineOpacity: 0.6,
                                lineCap: 'round',
                                lineJoin: 'round',
                                ...(routeStyle?.isDotted && { lineDasharray: WALK_DASH_PATTERN }),
                            }}
                            segmentedRoutes={segmentedRoutes}
                            routeEpoch={routeEpoch}
                            taxiActiveRouteGeoJSON={taxiActiveRouteGeoJSON}
                            isTaxiNavigation={!!isTaxiNavigation}
                            currentTaxiSegmentIndex={currentTaxiSegmentIndex}
                            imagesLoaded={!!imagesLoaded}
                            moveCamera={moveCamera}
                            cameraLocked={!!showFollowCamera}
                            maneuvers={maneuvers}
                            incidents={incidents}
                        />

                        {!isNavigating && routeOrigin && imagesLoaded && (
                            <MapLibreGL.PointAnnotation
                                key={`route-origin-${routeOrigin.latitude}-${routeOrigin.longitude}-${renderKey}`}
                                id="route-origin-marker"
                                coordinate={[routeOrigin.longitude, routeOrigin.latitude]}
                                anchor={{ x: 0.5, y: 1 }}
                            >
                                <View style={{
                                    width: 50,
                                    height: 50,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}>
                                    <Image
                                        source={PIN_NORMAL_IMAGE}
                                        style={{ width: 40, height: 40 }}
                                        resizeMode="contain"
                                    />
                                </View>
                            </MapLibreGL.PointAnnotation>
                        )}

                        {showStaticPuck && userLocation && (
                            <HomeLocationPuck lat={userLocation.lat} lng={userLocation.lng} accuracy={userLocation.accuracy} />
                        )}

                        {imagesLoaded && visibleIncidents.map((incident) => {
                            const IncidentSvgIcon = INCIDENT_SVG_ICONS[incident.type.name] ?? INCIDENT_SVG_ICONS.OTHER;

                            return (
                                <MapLibreGL.PointAnnotation
                                    key={`incident-${incident.id}-${renderKey}`}
                                    id={`incident-${incident.id}`}
                                    coordinate={[incident.lng, incident.lat]}
                                    anchor={INCIDENT_PIN_ANCHOR}
                                    onSelected={() => {
                                        // OTHER carries the user's own label ("Pothole")
                                        showToast(`Incident: ${incident.customType?.trim() || incident.type.label || incident.type.name}`);
                                    }}
                                >
                                    <View style={{
                                        width: INCIDENT_PIN_WIDTH,
                                        height: INCIDENT_PIN_HEIGHT,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}>
                                        {IncidentSvgIcon ? (
                                            <IncidentSvgIcon width={INCIDENT_PIN_WIDTH} height={INCIDENT_PIN_HEIGHT} />
                                        ) : (
                                            <Ionicons name="alert-circle" size={22} color="#F97316" />
                                        )}
                                    </View>
                                </MapLibreGL.PointAnnotation>
                            );
                        })}

                        {imagesLoaded && mapStyleState && !isNavigating && visibleRules.map((rule) => {
                            return (
                                <MapLibreGL.PointAnnotation
                                    key={`rule-${rule.id}-${renderKey}`}
                                    id={`rule-${rule.id}`}
                                    coordinate={[rule.lng, rule.lat]}
                                >
                                    <View style={{
                                        width: 22,
                                        height: 22,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}>
                                        {rule.type.img ? (
                                            <Image
                                                source={{ uri: rule.type.img }}
                                                style={{
                                                    width: 18,
                                                    height: 18,
                                                }}
                                                resizeMode="contain"
                                            />
                                        ) : (
                                            <Ionicons name="warning" size={16} color="#EF4444" />
                                        )}
                                    </View>
                                </MapLibreGL.PointAnnotation>
                            );
                        })}

                        {selectedLocation && imagesLoaded && (
                            <MapLibreGL.PointAnnotation
                                key={`selected-location-${renderKey}`}
                                id="selected-location-marker"
                                coordinate={[selectedLocation.lng, selectedLocation.lat]}
                            >
                                <View style={{
                                    width: 40,
                                    height: 40,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}>
                                    <View style={{
                                        position: 'absolute',
                                        width: 40,
                                        height: 40,
                                        borderRadius: 20,
                                        backgroundColor: '#EF4444',
                                        opacity: 0.3,
                                    }} />
                                    <View style={{
                                        width: 20,
                                        height: 20,
                                        borderRadius: 10,
                                        backgroundColor: '#EF4444',
                                        borderWidth: 3,
                                        borderColor: '#FFFFFF',
                                    }} />
                                </View>
                            </MapLibreGL.PointAnnotation>
                        )}

                        {clickedLocation && imagesLoaded && (
                            <MapLibreGL.PointAnnotation
                                key={`clicked-location-${renderKey}`}
                                id="clicked-location-marker"
                                coordinate={[clickedLocation.lng, clickedLocation.lat]}
                                anchor={{ x: 0.5, y: 1 }}
                            >
                                <View
                                    style={{
                                        width: 28,
                                        height: 28,
                                        alignItems: 'center',
                                        justifyContent: 'flex-end',
                                    }}
                                >
                                    <Image
                                        source={RED_PIN_IMAGE}
                                        style={{
                                            width: 28,
                                            height: 28,
                                        }}
                                        resizeMode="contain"
                                    />
                                </View>
                            </MapLibreGL.PointAnnotation>
                        )}

                        {waypointMarkers && imagesLoaded && waypointMarkers.map((wp, index) => (
                            <MapLibreGL.PointAnnotation
                                key={`waypoint-${index}-${wp.latitude}-${wp.longitude}-${renderKey}`}
                                id={`waypoint-marker-${index}`}
                                coordinate={[wp.longitude, wp.latitude]}
                                anchor={{ x: 0.5, y: 1 }}
                            >
                                <View style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'flex-end' }}>
                                    <Image
                                        source={WAYPOINT_PIN_IMAGE}
                                        style={{ width: 28, height: 28 }}
                                        resizeMode="contain"
                                    />
                                </View>
                            </MapLibreGL.PointAnnotation>
                        ))}

                        {selectedDestination && (
                            <MapLibreGL.PointAnnotation
                                key={`destination-${selectedDestination.latitude}-${selectedDestination.longitude}-${renderKey}`}
                                id="destination-marker"
                                coordinate={[selectedDestination.longitude, selectedDestination.latitude]}
                                anchor={{ x: 0.5, y: 1 }}
                            >
                                <View
                                    style={{
                                        width: 32,
                                        height: 32,
                                        alignItems: 'center',
                                        justifyContent: 'flex-end',
                                    }}
                                >
                                    {imagesLoaded ? (
                                        <Image
                                            source={RED_PIN_IMAGE}
                                            style={{
                                                width: 32,
                                                height: 32,
                                            }}
                                            resizeMode="contain"
                                        />
                                    ) : (
                                        <Ionicons name="location" size={32} color="#EF4444" />
                                    )}
                                </View>
                            </MapLibreGL.PointAnnotation>
                        )}

                        {offerPins && imagesLoaded && !isNavigating && offerPins.slice(0, MAX_OFFER_PINS).map((pin) => (
                            <MapLibreGL.PointAnnotation
                                key={`offer-${pin.id}-${renderKey}`}
                                id={`offer-pin-${pin.id}`}
                                coordinate={[pin.lng, pin.lat]}
                                onSelected={() => onOfferPinPress?.(pin)}
                            >
                                <View style={{
                                    width: 40,
                                    height: 40,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}>
                                    <Image
                                        source={EXPLORE_IMAGES[pin.icon] ?? EXPLORE_FALLBACK_IMAGE}
                                        style={{
                                            width: 36,
                                            height: 36,
                                        }}
                                        resizeMode="contain"
                                    />
                                </View>
                            </MapLibreGL.PointAnnotation>
                        ))}

                        {explorePlaces && imagesLoaded && explorePlaces.map((place, index) => {
                            const imageSource =
                                (exploreCategory && EXPLORE_IMAGES[exploreCategory]) || EXPLORE_FALLBACK_IMAGE;

                            return (
                                <MapLibreGL.PointAnnotation
                                    key={`explore-${exploreCategory}-${index}-${renderKey}`}
                                    id={`explore-place-${index}`}
                                    coordinate={[place.longitude, place.latitude]}
                                    onSelected={() => onExplorePlacePress?.(place)}
                                >
                                    <View style={{
                                        width: 40,
                                        height: 40,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}>
                                        <Image
                                            source={imageSource}
                                            style={{
                                                width: 36,
                                                height: 36,
                                            }}
                                            resizeMode="contain"
                                        />

                                    </View>
                                </MapLibreGL.PointAnnotation>
                            );
                        })}

                        {taxiStationsShape && imagesLoaded && (
                            <MapLibreGL.ShapeSource id="taxi-stations-source" shape={taxiStationsShape}>
                                <MapLibreGL.SymbolLayer
                                    id="taxi-stations-layer"
                                    style={{
                                        iconImage: 'taxiStation',
                                        iconSize: 0.9,
                                        iconAnchor: 'bottom',
                                        iconAllowOverlap: true,
                                        iconIgnorePlacement: true,
                                        textField: ['get', 'name'],
                                        textFont: ['JakartaSans'],
                                        textSize: 12,
                                        textColor: '#1F2937',
                                        textHaloColor: '#FFFFFF',
                                        textHaloWidth: 1.5,
                                        textAnchor: 'bottom',
                                        textOffset: [0, -4.8],
                                        textMaxWidth: 8,
                                        textOptional: true,
                                    }}
                                />
                            </MapLibreGL.ShapeSource>
                        )}
                    </MapLibreGL.MapView>
                    </MapGlassTarget>

                    {styleFailed && !mapStyleState && <MapLoadError retrying={styleLoading} onRetry={retryStyle} />}

                    {(!isNavigating || navCameraFree) && (
                        <MapCompass
                            ref={compassRef}
                            onPress={resetNorth}
                            // home: same 50dp size / 16dp inset as the glass buttons column, 12dp under its
                            // last button (measured by CampaignMapButton); needle and ticks kept within the ~24dp icon area
                            size={isHomeMap ? 50 : 44}
                            glyphSize={isHomeMap ? 32 : undefined}
                            style={isHomeMap ? { top: homeCompassSlot?.top ?? 330, right: homeCompassSlot?.right ?? 16 } : { top: 130, right: 16 }}
                        />
                    )}

                    {showFollowCamera && !!userLocation && imagesLoaded && mapHeight > 0 && (
                        <View
                            pointerEvents="none"
                            style={[
                                styles.navPuckOverlay,
                                { top: mapHeight * navPuckFraction - (NAV_PUCK_OVERLAY_SIZE * navMarker.overlayScale) / 2 - NAV_PUCK_FORWARD_PX },
                            ]}
                        >
                            <Image
                                source={navMarker.image}
                                style={{
                                    width: NAV_PUCK_OVERLAY_SIZE * navMarker.overlayAspect * navMarker.overlayScale,
                                    height: NAV_PUCK_OVERLAY_SIZE * navMarker.overlayScale,
                                }}
                                resizeMode="stretch"
                            />
                        </View>
                    )}
                </View>
            </View >
        );
    }
);

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    mapSurface: {
        flex: 1,
    },
    navPuckOverlay: {
        position: 'absolute',
        left: 0,
        right: 0,
        alignItems: 'center',
    },
});

CustomGebetaMap.displayName = 'CustomGebetaMap';

export default CustomGebetaMap;
export type { ExtendedGebetaMapProps };
