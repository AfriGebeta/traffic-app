import { useRef, useCallback, useEffect } from 'react';
import * as Location from '../../../shared/services/location';
import type { GebetaMapRef } from '@gebeta/tiles-react-native';
import { showToast } from '../../../shared/utils/toast';
import { buildSegmentedRoutesFromPosition, calculateBearing, calculateDistance, matchTaxiPosition } from '../utils/navigationUtils';
import { getAppConfig } from '../../../shared/config/remoteConfigValues';
import { navPerfStart } from '../../../shared/utils/navPerf';
interface UseLocationTrackingProps {
    routeCoordinates: React.MutableRefObject<[number, number][]>;
    isNavigatingRef: React.MutableRefObject<boolean>;
    mapRef: React.RefObject<GebetaMapRef | null>;
    isOffRoute: boolean;
    setUserLocation?: (location: { lat: number; lng: number; accuracy?: number; speed?: number }) => void;
    setCurrentHeading: (heading: number) => void;
    setRouteGeoJSON: (geoJSON: any) => void;

    setRemainingDistance: (distance: number) => void;
    setRemainingTime: (time: number) => void;
    setIsOffRoute: (value: boolean) => void;
    setIsRecalculating: (value: boolean) => void;
    updateInstructionBasedOnPosition?: (lat: number, lng: number) => void;
    recalculateRoute: (fromLocation?: { lat: number; lng: number }) => Promise<void>;
    rerouteTimeout: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
    totalRouteDistance: number;
    totalRouteDuration: number;
    routeManeuversRef?: React.MutableRefObject<any[]>;
    currentManeuverIndexRef?: React.MutableRefObject<number>;
    setCurrentSpeed?: (speed: number) => void;
    onTaxiFix?: (fix: { lat: number; lng: number; accuracy?: number; speed?: number; timestamp?: number }) => void;
    // Taxi-specific
    taxiSegments?: Array<{
        polyline: string;
        type: string;
        mode: string;
    }>;
    setSegmentedRoutes?: (routes: Array<{
        geoJSON: any;
        isWalking: boolean;
        segmentIndex: number;
    }>) => void;
    updateNavigationState?: (
        location: { lat: number; lng: number; accuracy?: number; speed?: number },
        routes: Array<{
            geoJSON: any;
            isWalking: boolean;
            segmentIndex: number;
        }>
    ) => void;
    onArrival?: () => void;
    onDestinationReached?: () => void;
    offRouteProfileRef?: React.MutableRefObject<{
        thresholdM: number;
        delayMs: number;
        headingDiverge: boolean;
        minRetriggerMs: number;
    } | null>;
    activeSegmentIndexRef?: React.MutableRefObject<number>;
}

const ARRIVAL_DISTANCE_METERS = 80;
const TRUE_ARRIVAL_DISTANCE_METERS = 12;
const BACKTRACK_MARGIN_METERS = 25;

export const useLocationTracking = ({
    routeCoordinates,
    isNavigatingRef,
    mapRef,
    isOffRoute,
    setUserLocation,
    setCurrentHeading,

    setRouteGeoJSON,
    setRemainingDistance,
    setRemainingTime,
    setIsOffRoute,
    setIsRecalculating,
    updateInstructionBasedOnPosition,
    recalculateRoute,
    rerouteTimeout,
    totalRouteDistance,
    totalRouteDuration,
    routeManeuversRef,

    currentManeuverIndexRef,
    setCurrentSpeed,
    taxiSegments,
    onTaxiFix,
    setSegmentedRoutes,
    updateNavigationState,
    onArrival,
    onDestinationReached,
    offRouteProfileRef,
    activeSegmentIndexRef,
}: UseLocationTrackingProps) => {
    const locationSubscription = useRef<Location.LocationSubscription | null>(null);
    const lastClosestIndex = useRef<number>(0);
    const isOffRouteRef = useRef<boolean>(false);

    const offRouteStartTime = useRef<number | null>(null);
    const lastOffRoutePosition = useRef<{ lat: number; lng: number } | null>(null);
    const headingDivergeStartRef = useRef<number | null>(null);  // when heading first diverged
    const headingDivergeDistRef = useRef<number>(0);             // distance-from-route at that moment
    const currentGPSIntervalRef = useRef<number>(getAppConfig().navGpsIntervalMs);

    const locationCallbackRef = useRef<((location: Location.LocationObject) => void) | null>(null);
    const latestTaxiFixRef = useRef<Location.LocationObject | null>(null);
    const lastRenderedMarkerRef = useRef<{ lat: number; lng: number } | null>(null);
    const hasArrivedRef = useRef<boolean>(false);
    const hasReachedRef = useRef<boolean>(false);
    const lastRerouteRequestRef = useRef<number>(0);
    const offRouteEntryIndex = useRef<number>(0);

    const onTaxiFixRef = useRef(onTaxiFix);
    onTaxiFixRef.current = onTaxiFix;
    const recalculateRouteRef = useRef(recalculateRoute);
    recalculateRouteRef.current = recalculateRoute;
    const taxiSegmentsRef = useRef(taxiSegments);
    taxiSegmentsRef.current = taxiSegments;
    const totalRouteDistanceRef = useRef(totalRouteDistance);
    totalRouteDistanceRef.current = totalRouteDistance;
    const totalRouteDurationRef = useRef(totalRouteDuration);
    totalRouteDurationRef.current = totalRouteDuration;

    useEffect(() => {
        if (taxiSegments && isNavigatingRef.current) {
            if (rerouteTimeout.current) clearTimeout(rerouteTimeout.current);
            rerouteTimeout.current = null;
            isOffRouteRef.current = false;
            offRouteStartTime.current = null;
            lastRerouteRequestRef.current = 0;
            lastOffRoutePosition.current = null;
            headingDivergeStartRef.current = null;
            lastClosestIndex.current = 0;
            if (latestTaxiFixRef.current) locationCallbackRef.current?.(latestTaxiFixRef.current);
        }
    }, [taxiSegments, isNavigatingRef, rerouteTimeout]);

    const stopLocationTracking = useCallback(() => {
        if (locationSubscription.current) {
            locationSubscription.current.remove();
            locationSubscription.current = null;
        }
        lastClosestIndex.current = 0;
        isOffRouteRef.current = false;
        offRouteStartTime.current = null;
        lastOffRoutePosition.current = null;
        headingDivergeStartRef.current = null;
        currentGPSIntervalRef.current = getAppConfig().navGpsIntervalMs;
        locationCallbackRef.current = null;
        latestTaxiFixRef.current = null;
        hasArrivedRef.current = false;
        hasReachedRef.current = false;
        lastRerouteRequestRef.current = 0;
    }, []);

    const startLocationTracking = useCallback(async () => {
        try {
            const { status } = await Location.requestForegroundPermissionsAsync();
            if (status !== 'granted') {
                showToast('Permission Denied: Location permission is required for navigation');
                return;
            }

            if (locationSubscription.current) {
                locationSubscription.current.remove();
            }

            hasArrivedRef.current = false;

            hasReachedRef.current = false;

            locationCallbackRef.current = (location: Location.LocationObject) => {
                const endFix = navPerfStart('nav.fix');
                const { latitude, longitude, heading, speed } = location.coords;
                const taxiLegs = taxiSegmentsRef.current;
                if (taxiLegs) {
                    latestTaxiFixRef.current = location;
                    onTaxiFixRef.current?.({
                        lat: latitude, lng: longitude,
                        accuracy: location.coords.accuracy ?? undefined,
                        speed: speed ?? undefined, timestamp: location.timestamp
                    });
                }

                if (speed !== null && speed >= 0) {
                    setCurrentSpeed?.(Math.round(speed * 3.6)); // m/s → km/h
                }

                let displayLat = latitude;
                let displayLng = longitude;
                let closestIndex = lastClosestIndex.current;
                let distanceFromRoute = Infinity;

                if (isNavigatingRef.current && routeCoordinates.current.length > 0) {

                    if (lastClosestIndex.current > routeCoordinates.current.length - 2) {
                        lastClosestIndex.current = 0;
                        closestIndex = 0;
                    }

                    let minDistance = Infinity;
                    let snappedLat = latitude;
                    let snappedLng = longitude;

                    if (taxiLegs) {
                        const match = matchTaxiPosition(
                            taxiLegs, activeSegmentIndexRef?.current ?? 0, latitude, longitude
                        );
                        closestIndex = match.index;
                        minDistance = match.distance;
                        snappedLat = match.lat;
                        snappedLng = match.lng;
                        lastClosestIndex.current = closestIndex;
                    } else {
                        const SEARCH_WINDOW = 50;
                        const startIndex = Math.max(0, lastClosestIndex.current - SEARCH_WINDOW);
                        const endIndex = Math.min(routeCoordinates.current.length - 1, lastClosestIndex.current + SEARCH_WINDOW);

                        for (let i = startIndex; i < endIndex; i++) {
                            const [lng1, lat1] = routeCoordinates.current[i];
                            const [lng2, lat2] = routeCoordinates.current[i + 1];

                            const dx = lng2 - lng1;
                            const dy = lat2 - lat1;

                            if (dx === 0 && dy === 0) {
                                const dist = calculateDistance(latitude, longitude, lat1, lng1);
                                if (dist < minDistance) {
                                    minDistance = dist;
                                    closestIndex = i;
                                    snappedLat = lat1;
                                    snappedLng = lng1;
                                }

                                continue;
                            }
                            const t = Math.max(0, Math.min(1,
                                ((longitude - lng1) * dx + (latitude - lat1) * dy) / (dx * dx + dy * dy)
                            ));

                            const projLat = lat1 + t * dy;
                            const projLng = lng1 + t * dx;

                            const dist = calculateDistance(latitude, longitude, projLat, projLng);

                            if (dist < minDistance) {
                                minDistance = dist;
                                closestIndex = i;
                                snappedLat = projLat;
                                snappedLng = projLng;
                            }

                        }

                        if (minDistance > 100) {
                            for (let i = 0; i < routeCoordinates.current.length - 1; i++) {
                                if (i >= startIndex && i < endIndex) continue;

                                const [lng1, lat1] = routeCoordinates.current[i];
                                const [lng2, lat2] = routeCoordinates.current[i + 1];

                                const dx = lng2 - lng1;
                                const dy = lat2 - lat1;

                                if (dx === 0 && dy === 0) {
                                    const dist = calculateDistance(latitude, longitude, lat1, lng1);
                                    if (dist < minDistance) {
                                        minDistance = dist;
                                        closestIndex = i;
                                        snappedLat = lat1;
                                        snappedLng = lng1;
                                    }
                                    continue;
                                }

                                const t = Math.max(0, Math.min(1,
                                    ((longitude - lng1) * dx + (latitude - lat1) * dy) / (dx * dx + dy * dy)
                                ));

                                const projLat = lat1 + t * dy;
                                const projLng = lng1 + t * dx;
                                const dist = calculateDistance(latitude, longitude, projLat, projLng);

                                if (dist < minDistance) {
                                    minDistance = dist;
                                    closestIndex = i;
                                    snappedLat = projLat;
                                    snappedLng = projLng;
                                }
                            }
                        }

                        if (closestIndex >= lastClosestIndex.current) {
                            lastClosestIndex.current = closestIndex;
                        } else {
                            const held = routeCoordinates.current[lastClosestIndex.current];
                            const heldDistance = held
                                ? calculateDistance(latitude, longitude, held[1], held[0])
                                : Infinity;

                            if (heldDistance - minDistance > BACKTRACK_MARGIN_METERS) {
                                lastClosestIndex.current = closestIndex;
                            } else {
                                closestIndex = lastClosestIndex.current;
                                if (held) {
                                    snappedLng = held[0];
                                    snappedLat = held[1];
                                    minDistance = heldDistance;
                                }
                            }
                        }

                    }

                    distanceFromRoute = minDistance;

                    displayLat = snappedLat;
                    displayLng = snappedLng;

                    const cfg = getAppConfig();
                    const profile = offRouteProfileRef?.current ?? null;
                    const OFF_ROUTE_THRESHOLD = profile?.thresholdM ?? cfg.offRouteThresholdM;
                    const OFF_ROUTE_DELAY = profile?.delayMs ?? cfg.offRouteDelayMs;
                    const RETRIGGER_MS = profile?.minRetriggerMs ?? 0;
                    const HEADING_DIVERGE_ENABLED = profile ? profile.headingDiverge : true;

                    const HEADING_DIVERGE_ANGLE = cfg.headingDivergeAngleDeg;
                    const HEADING_DIVERGE_TIME = cfg.headingDivergeTimeMs;
                    const HEADING_MIN_SPEED = cfg.headingMinSpeed;
                    const HEADING_MIN_DISTANCE = cfg.headingMinDistanceM;
                    let divergedByHeading = false;
                    if (
                        HEADING_DIVERGE_ENABLED &&
                        (speed ?? 0) > HEADING_MIN_SPEED &&
                        heading !== null && heading !== undefined &&
                        distanceFromRoute > HEADING_MIN_DISTANCE &&
                        closestIndex < routeCoordinates.current.length - 1
                    ) {
                        const [rLng1, rLat1] = routeCoordinates.current[closestIndex];
                        const [rLng2, rLat2] = routeCoordinates.current[closestIndex + 1];
                        const routeBearing = calculateBearing([rLng1, rLat1], [rLng2, rLat2]);
                        let angDiff = Math.abs(heading - routeBearing);
                        if (angDiff > 180) angDiff = 360 - angDiff;
                        if (angDiff > HEADING_DIVERGE_ANGLE) {
                            if (headingDivergeStartRef.current === null) {
                                headingDivergeStartRef.current = Date.now();
                                headingDivergeDistRef.current = distanceFromRoute;
                            } else if (
                                Date.now() - headingDivergeStartRef.current >= HEADING_DIVERGE_TIME &&
                                distanceFromRoute > headingDivergeDistRef.current
                            ) {
                                divergedByHeading = true;
                            }
                        } else {
                            headingDivergeStartRef.current = null;
                        }
                    } else {
                        headingDivergeStartRef.current = null;
                    }

                    const offRoute = distanceFromRoute > OFF_ROUTE_THRESHOLD || divergedByHeading;

                    if (taxiLegs && offRoute) {
                        displayLat = latitude;
                        displayLng = longitude;
                    }

                    if (offRoute) {
                        lastOffRoutePosition.current = { lat: latitude, lng: longitude };

                        if (!isOffRouteRef.current) {

                            isOffRouteRef.current = true;
                            offRouteStartTime.current = Date.now();
                            offRouteEntryIndex.current = lastClosestIndex.current;
                            setIsOffRoute(true);
                            showToast(`Off Route: You are ${distanceFromRoute.toFixed(0)}m off the planned route`);


                            if (rerouteTimeout.current) {
                                clearTimeout(rerouteTimeout.current);
                                if (taxiLegs) rerouteTimeout.current = null;
                            }
                        } else {

                            const now = Date.now();
                            const timeOffRoute = now - (offRouteStartTime.current || 0);
                            const sinceLastRequest = now - lastRerouteRequestRef.current;

                            if (
                                timeOffRoute >= OFF_ROUTE_DELAY &&
                                !rerouteTimeout.current &&
                                sinceLastRequest >= RETRIGGER_MS
                            ) {

                                console.log('triggering recalculation - offroute for', timeOffRoute, 'ms');
                                lastRerouteRequestRef.current = now;
                                setIsRecalculating(true);

                                rerouteTimeout.current = setTimeout(() => {
                                    if (isNavigatingRef.current && lastOffRoutePosition.current) {
                                        const recalculate = taxiSegmentsRef.current ? recalculateRouteRef.current : recalculateRoute;
                                        recalculate(lastOffRoutePosition.current);
                                    }
                                    rerouteTimeout.current = null;
                                }, 100);
                            }
                        }
                    } else {
                        if (isOffRouteRef.current) {

                            isOffRouteRef.current = false;
                            offRouteStartTime.current = null;
                            lastOffRoutePosition.current = null;
                            lastRerouteRequestRef.current = 0;
                            setIsOffRoute(false);
                            setIsRecalculating(false);

                            if (rerouteTimeout.current) {
                                clearTimeout(rerouteTimeout.current);
                                rerouteTimeout.current = null;
                            }

                            if (lastClosestIndex.current > offRouteEntryIndex.current) {
                                showToast('back on Route: you are back on the planned route');
                            }
                        }
                    }

                    if (closestIndex < routeCoordinates.current.length - 1) {
                        const currentPoint: [number, number] = [displayLng, displayLat];
                        const nextPoint = routeCoordinates.current[closestIndex + 1];
                        const bearing = calculateBearing(currentPoint, nextPoint);
                        setCurrentHeading(bearing);
                    } else if (heading !== null && heading !== undefined) {
                        setCurrentHeading(heading);
                    }

                    if (routeManeuversRef && currentManeuverIndexRef) {
                        const maneuvers = routeManeuversRef.current;
                        const nextManeuver = maneuvers[currentManeuverIndexRef.current];
                        if (
                            nextManeuver?.begin_shape_index !== undefined &&
                            routeCoordinates.current[nextManeuver.begin_shape_index]
                        ) {
                            const [mLng, mLat] = routeCoordinates.current[nextManeuver.begin_shape_index];
                            const distToTurn = calculateDistance(displayLat, displayLng, mLat, mLng);
                            if (distToTurn < 100 && currentGPSIntervalRef.current !== 1000) {
                                void restartAtInterval(1000);
                            }
                        }
                    }

                    const remainingCoords = routeCoordinates.current.slice(closestIndex + 1);
                    if (remainingCoords.length > 0) {
                        const routeFromMarker = [[displayLng, displayLat] as [number, number], ...remainingCoords];

                        if (taxiSegmentsRef.current && setSegmentedRoutes) {
                            const updatedSegments = buildSegmentedRoutesFromPosition(
                                taxiSegmentsRef.current,
                                closestIndex,
                                displayLat,
                                displayLng,
                                true,
                                activeSegmentIndexRef?.current
                            );

                            lastRenderedMarkerRef.current = { lat: displayLat, lng: displayLng };

                            const taxiFix = {
                                lat: displayLat,
                                lng: displayLng,
                                accuracy: location.coords.accuracy ?? undefined,
                                speed: speed ?? undefined,
                            };

                            if (updateNavigationState) {
                                updateNavigationState(taxiFix, updatedSegments);
                            } else {
                                setSegmentedRoutes(updatedSegments);
                                if (setUserLocation) {
                                    setUserLocation(taxiFix);
                                }
                            }
                        } else {

                            lastRenderedMarkerRef.current = { lat: displayLat, lng: displayLng };

                            if (setUserLocation) {
                                setUserLocation({
                                    lat: displayLat,
                                    lng: displayLng,
                                    accuracy: location.coords.accuracy ?? undefined,
                                    speed: speed ?? undefined,
                                });
                            }
                        }

                        let totalDistance = 0;
                        for (let i = 0; i < routeFromMarker.length - 1; i++) {
                            const [lng1, lat1] = routeFromMarker[i];
                            const [lng2, lat2] = routeFromMarker[i + 1];

                            const R = 6371000;
                            const dLat = (lat2 - lat1) * Math.PI / 180;
                            const dLng = (lng2 - lng1) * Math.PI / 180;
                            const a =
                                Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                                Math.cos(lat1 * Math.PI / 180) *
                                Math.cos(lat2 * Math.PI / 180) *
                                Math.sin(dLng / 2) *
                                Math.sin(dLng / 2);
                            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
                            totalDistance += R * c;
                        }

                        setRemainingDistance(totalDistance);

                        const averageSpeedMps = totalRouteDistanceRef.current > 0 && totalRouteDurationRef.current > 0
                            ? totalRouteDistanceRef.current / totalRouteDurationRef.current
                            : (25 * 1000) / 3600;
                        const estimatedTime = totalDistance / averageSpeedMps;
                        setRemainingTime(estimatedTime);

                        // ~80m out: show the arrival modal, but keep navigating.
                        if (
                            !hasArrivedRef.current &&
                            !isOffRouteRef.current &&
                            totalDistance > 0 &&
                            totalDistance <= ARRIVAL_DISTANCE_METERS &&
                            onArrival
                        ) {
                            hasArrivedRef.current = true;
                            onArrival();
                        }

                        if (
                            !hasReachedRef.current &&
                            !isOffRouteRef.current &&
                            totalDistance <= TRUE_ARRIVAL_DISTANCE_METERS &&
                            onDestinationReached
                        ) {
                            hasReachedRef.current = true;
                            onDestinationReached();
                        }
                    } else if (!hasReachedRef.current && onDestinationReached) {
                        hasArrivedRef.current = true;
                        hasReachedRef.current = true;
                        onArrival?.();
                        onDestinationReached();
                    }
                } else {
                    if (setUserLocation) {
                        setUserLocation({ lat: displayLat, lng: displayLng });
                    }
                }

                updateInstructionBasedOnPosition?.(displayLat, displayLng);
                endFix();
            };

            const restartAtInterval = async (newInterval: number) => {
                if (currentGPSIntervalRef.current === newInterval) return;
                currentGPSIntervalRef.current = newInterval;
                if (locationSubscription.current) {
                    locationSubscription.current.remove();
                }
                try {
                    locationSubscription.current = await Location.watchPositionAsync(
                        {
                            accuracy: Location.Accuracy.BestForNavigation,
                            timeInterval: newInterval,
                            distanceInterval: 0,
                            mayShowUserSettingsDialog: true,
                        },
                        (loc) => locationCallbackRef.current?.(loc)
                    );
                } catch (error) {
                }
            };

            locationSubscription.current = await Location.watchPositionAsync(
                {
                    accuracy: Location.Accuracy.BestForNavigation,
                    timeInterval: getAppConfig().navGpsIntervalMs,
                    distanceInterval: 0,
                    mayShowUserSettingsDialog: true,
                },
                (loc) => locationCallbackRef.current?.(loc)
            );
        } catch (error) {
            console.error('Error starting location tracking:', error);
            showToast('Location Error: Could not start location tracking');
        }
    }, [
        isOffRoute,
        setUserLocation,
        setCurrentHeading,
        setRouteGeoJSON,
        setRemainingDistance,
        setRemainingTime,
        setIsOffRoute,
        setIsRecalculating,
        updateInstructionBasedOnPosition,
        recalculateRoute,

        totalRouteDistance,
        totalRouteDuration,
        taxiSegments,
        setSegmentedRoutes,
        updateNavigationState,
        onArrival,
        onDestinationReached,
    ]);

    return {
        startLocationTracking,
        stopLocationTracking,
        resetClosestIndex: () => {
            lastClosestIndex.current = 0;
        },
        setClosestIndex: (index: number) => {
            lastClosestIndex.current = Math.max(0, index);
        },
    };
};
