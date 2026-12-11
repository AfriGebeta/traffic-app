import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from '../../../shared/theme/ThemeContext';
import { useGlass } from '../../../shared/theme/glass';
import { GlassSheen } from '../../../shared/components/GlassSheen';

export const Map3DButton: React.FC = () => {
    const router = useRouter();
    const { isDark } = useTheme();
    const glass = useGlass();

    if (!__DEV__) return null;

    return (
        <View className="mt-3 items-end">
            <TouchableOpacity
                onPress={() => router.push('/map3d-test')}
                accessibilityRole="button"
                accessibilityLabel="Open 3D map"
                className="rounded-full p-3"
                style={glass.surface}
            >
                <GlassSheen />
                <View style={{ width: 24, height: 24, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: isDark ? '#F8FAFC' : '#0F172A' }}>3D</Text>
                </View>
            </TouchableOpacity>
        </View>
    );
};
