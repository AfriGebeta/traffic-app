import React, { useEffect, useState } from 'react';
import { View, ActivityIndicator } from 'react-native';
import * as Linking from 'expo-linking';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { TrafficMap } from '../modules/map';
import type { SharedRoute } from '../modules/map/components/TrafficMap';
import { useUserRegistration } from '../modules/register/hooks/useUserRegistration';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { resolveLocationUrl, type SharedLocation } from '../shared/utils/deepLinking';
import { useTheme } from '../shared/theme/ThemeContext';
import { getColdStartHomePromptRoute } from '../modules/places/utils/homeOnboarding';
import { resolveProfileGateRoute } from '../modules/register/utils/profileGate';
import { LANGUAGE_SELECTION_PENDING_KEY } from '../modules/onboarding/screens/SelectLanguageScreen';

const GUEST_MODE_KEY = '@traffic_app_guest_mode';

type RouteParams = ReturnType<typeof useLocalSearchParams>;

function locationFromParams(params: RouteParams): SharedLocation | null {
  const lat = params.lat || params.sharedLat;
  const lng = params.lng || params.sharedLng;

  if (!lat || !lng) return null;

  return {
    lat: parseFloat(lat as string),
    lng: parseFloat(lng as string),
    name: (params.name || params.sharedName) as string || undefined,
    city: (params.city || params.sharedCity) as string || undefined,
    country: (params.country || params.sharedCountry) as string || undefined,
    type: (params.type || params.sharedType) as string || undefined,
    businessId: typeof params.businessId === 'string' && params.businessId ? params.businessId : undefined,
  };
}

function routeFromParams(params: RouteParams): SharedRoute | undefined {
  const destLat = parseFloat(params.routeDestLat as string);
  const destLng = parseFloat(params.routeDestLng as string);
  if (!Number.isFinite(destLat) || !Number.isFinite(destLng)) return undefined;

  const originLat = parseFloat(params.routeOriginLat as string);
  const originLng = parseFloat(params.routeOriginLng as string);
  const hasOrigin = Number.isFinite(originLat) && Number.isFinite(originLng);

  return {
    destination: { lat: destLat, lng: destLng, name: (params.routeDestName as string) || undefined },
    origin: hasOrigin
      ? { lat: originLat, lng: originLng, name: (params.routeOriginName as string) || undefined }
      : undefined,
    waypoints: waypointsFromParam(params.routeWaypoints),
    mode: params.routeMode === 'walking' ? 'walking' : 'driving',
    nonce: typeof params.routeNonce === 'string' && params.routeNonce ? params.routeNonce : undefined,
    clientToken: typeof params.routeClientToken === 'string' && params.routeClientToken ? params.routeClientToken : undefined,
  };
}

function waypointsFromParam(raw: RouteParams[string]): SharedRoute['waypoints'] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng));
  } catch {
    return [];
  }
}

export default function Index() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const { colors: theme } = useTheme();
  const [isChecking, setIsChecking] = useState(true);

  const [sharedLocation, setSharedLocation] = useState<SharedLocation | null>(() =>
    locationFromParams(params)
  );
  const { getStoredUser } = useUserRegistration();

  useEffect(() => {
    checkRegistration();
  }, []);

  useEffect(() => {
    let cancelled = false;

    const applyUrl = async (url: string | null) => {
      if (!url) return;
      const location = await resolveLocationUrl(url);
      if (location && !cancelled) {
        setSharedLocation({ ...location });
      }
    };

    const subscription = Linking.addEventListener('url', ({ url }) => {
      void applyUrl(url);
    });
    Linking.getInitialURL().then((url) => {
      void applyUrl(url);
    });

    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    const location = locationFromParams(params);
    if (location) {
      setSharedLocation(location);
    }
  }, [params.lat, params.lng, params.sharedLat, params.sharedLng, params.name, params.sharedName, params.businessId]);

  const checkRegistration = async () => {
    const hasSeenOnboarding = await AsyncStorage.getItem('hasSeenOnboarding');

    if (!hasSeenOnboarding) {
      router.replace('/onboarding');
      return;
    }

    const languagePending = await AsyncStorage.getItem(LANGUAGE_SELECTION_PENDING_KEY);
    if (languagePending) {
      router.replace('/select-language');
      return;
    }

    const user = await getStoredUser();
    const guestMode = await AsyncStorage.getItem(GUEST_MODE_KEY);

    if (!user && !guestMode) {
      router.replace('/telegram-login');
      return;
    }

    if (user) {
      const gateRoute = await resolveProfileGateRoute();
      if (gateRoute) {
        router.replace(gateRoute as any);
        return;
      }

      const homePromptRoute = await getColdStartHomePromptRoute();
      if (homePromptRoute) {
        router.replace(homePromptRoute as any);
        return;
      }
    }

    setIsChecking(false);
  };

  if (isChecking) {
    return (
      <View className="flex-1 items-center justify-center" style={{ backgroundColor: theme.background }}>
        <ActivityIndicator size="large" color={theme.primary} />
      </View>
    );
  }

  return <TrafficMap sharedLocation={sharedLocation} sharedRoute={routeFromParams(params)} taxiDestination={params.taxiDestLat && params.taxiDestLng ? {
    lat: parseFloat(params.taxiDestLat as string),
    lng: parseFloat(params.taxiDestLng as string),
    name: params.taxiDestName as string || 'Destination',
  } : undefined} showTaxiMode={params.showTaxiMode === 'true'} voiceDestination={params.voiceDestLat && params.voiceDestLng ? {
    lat: parseFloat(params.voiceDestLat as string),
    lng: parseFloat(params.voiceDestLng as string),
    name: params.voiceDestName as string || 'Destination',
  } : undefined} openReport={typeof params.openReport === 'string' ? params.openReport : undefined} />;
}
