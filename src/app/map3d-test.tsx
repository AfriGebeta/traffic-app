import React, { useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Gebeta3DMap, type Gebeta3DMapRef } from '../components/Gebeta3DMap';
import { useRemoteConfig } from '../shared/contexts/RemoteConfigContext';


type Theme = 'modern' | 'light' | 'dark';

const PLACES: { label: string; center: [number, number]; zoom: number }[] = [
    { label: 'CBE + Stadium', center: [38.7553, 9.0135], zoom: 16.2 },
    { label: 'Museum', center: [38.7625, 9.0215], zoom: 17 },
    { label: 'Palace', center: [38.7604, 9.0169], zoom: 17 },
    { label: 'Adwa', center: [38.7527, 9.0339], zoom: 17 },
    { label: 'Abune Petros', center: [38.7511, 9.0333], zoom: 18.5 },
    { label: 'Bridge', center: [38.7816, 9.014], zoom: 17.5 },
];

const THEMES: Theme[] = ['modern', 'light', 'dark'];

function Chip({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
    return (
        <Pressable
            onPress={onPress}
            style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 999,
                backgroundColor: active ? '#F59E0B' : '#FFFFFF',
                borderWidth: 1,
                borderColor: active ? '#F59E0B' : '#E2E8F0',
            }}
        >
            <Text style={{ fontSize: 13, fontWeight: '600', color: active ? '#FFFFFF' : '#334155' }}>{label}</Text>
        </Pressable>
    );
}

export default function Map3DTestScreen() {
    const insets = useSafeAreaInsets();
    const { apiKey } = useRemoteConfig();
    const mapRef = useRef<Gebeta3DMapRef>(null);
    const [theme, setTheme] = useState<Theme>('modern');
    const [adaptive, setAdaptive] = useState(false);
    const [status, setStatus] = useState('Loading…');
    const [loadStartedAt] = useState(() => Date.now());

    if (!__DEV__) return <Redirect href="/" />;
    if (!apiKey) return null;

    return (
        <View style={{ flex: 1, backgroundColor: '#E5E7EB' }}>
            <Gebeta3DMap
                ref={mapRef}
                apiKey={apiKey}
                theme={theme}
                adaptiveResolution={adaptive}
                initialCamera={{ center: PLACES[0].center, zoom: PLACES[0].zoom, pitch: 60 }}
                onLoad={() => {
                    const seconds = ((Date.now() - loadStartedAt) / 1000).toFixed(1);
                    console.log(`map3d: loaded in ${seconds}s`);
                    setStatus(`Loaded in ${seconds}s`);
                }}
                onLandmarkPress={(id) => console.log('map3d: landmark pressed', id)}
                onError={(message) => {
                    console.warn('map3d: error', message);
                    setStatus(`Error: ${message}`);
                }}
            />

            <View style={{ position: 'absolute', top: insets.top + 8, left: 12, right: 12, gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Pressable
                        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
                        style={{
                            width: 36,
                            height: 36,
                            borderRadius: 18,
                            backgroundColor: '#FFFFFF',
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                        }}
                    >
                        <Ionicons name="arrow-back" size={20} color="#0F172A" />
                    </Pressable>
                    <View
                        style={{
                            flex: 1,
                            backgroundColor: 'rgba(255,255,255,0.92)',
                            borderRadius: 10,
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                        }}
                    >
                        <Text numberOfLines={1} style={{ fontSize: 12, color: '#334155' }}>
                            3D test · {status}
                        </Text>
                    </View>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {PLACES.map((place) => (
                        <Chip
                            key={place.label}
                            label={place.label}
                            onPress={() =>
                                mapRef.current?.moveTo({ center: place.center, zoom: place.zoom, pitch: 60, duration: 1500 })
                            }
                        />
                    ))}
                </ScrollView>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                    {THEMES.map((t) => (
                        <Chip key={t} label={t} active={theme === t} onPress={() => setTheme(t)} />
                    ))}
                    <Chip label="adaptive" active={adaptive} onPress={() => setAdaptive((a) => !a)} />
                </View>
            </View>
        </View>
    );
}
