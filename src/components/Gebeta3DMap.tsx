import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { useRemoteConfig } from '../shared/contexts/RemoteConfigContext';

type LngLat = [number, number];

export interface Gebeta3DCamera {
    center?: LngLat;
    zoom?: number;
    pitch?: number;
    bearing?: number;
}

export interface Gebeta3DMapRef {
    moveTo: (camera: Gebeta3DCamera & { duration?: number }) => void;
}

export interface Gebeta3DMapProps {
    apiKey: string;
    initialCamera?: Gebeta3DCamera;
    theme?: 'modern' | 'light' | 'dark';
    lanes?: boolean;
    hotspots?: boolean;
    adaptiveResolution?: boolean;
    route?: { coordinates: LngLat[]; color?: string; width?: number } | null;
    markers?: { id: string; lngLat: LngLat; imageUrl?: string; size?: [number, number]; color?: string }[];
    user?: { lngLat: LngLat; heading?: number } | null;
    onLoad?: () => void;
    onPress?: (lngLat: LngLat) => void;
    onMarkerPress?: (id: string) => void;
    onLandmarkPress?: (id: string) => void;
    onMove?: (camera: Required<Gebeta3DCamera> & { byUser: boolean }) => void;
    onError?: (message: string) => void;
    style?: StyleProp<ViewStyle>;
}

export const Gebeta3DMap = forwardRef<Gebeta3DMapRef, Gebeta3DMapProps>(function Gebeta3DMap(props, ref) {
    const { theme = 'modern', lanes = true, adaptiveResolution = false, route = null, markers, user = null, apiKey } = props;
    const { map3dPageUrl } = useRemoteConfig();
    const webView = useRef<WebView>(null);
    const ready = useRef(false);
    const camera = useRef<Gebeta3DCamera>(props.initialCamera ?? {});

    const send = useCallback((message: object) => {
        if (ready.current) webView.current?.injectJavaScript(`window.gebeta3D(${JSON.stringify(message)}); true;`);
    }, []);

    useImperativeHandle(ref, () => ({ moveTo: (to) => send({ type: 'camera', ...to }) }), [send]);

    useEffect(() => {
        ready.current = false;
    }, [map3dPageUrl]);

    useEffect(() => send({ type: 'look', theme, lanes, adaptiveResolution }), [send, theme, lanes, adaptiveResolution]);
    useEffect(() => send({ type: 'route', route }), [send, route]);
    useEffect(() => send({ type: 'markers', markers: markers ?? [] }), [send, markers]);
    useEffect(() => send({ type: 'user', user }), [send, user]);

    const onMessage = (event: WebViewMessageEvent) => {
        let parsed: any;
        try {
            parsed = JSON.parse(event.nativeEvent.data);
        } catch {
            return;
        }
        const { type, ...data } = parsed;
        if (type === 'ready') {
            ready.current = true;
            send({ type: 'init', apiKey, theme, lanes, adaptiveResolution, hotspots: props.hotspots ?? true, ...camera.current });
            send({ type: 'route', route });
            send({ type: 'markers', markers: markers ?? [] });
            send({ type: 'user', user });
        } else if (type === 'load') props.onLoad?.();
        else if (type === 'press') props.onPress?.(data.lngLat);
        else if (type === 'marker') props.onMarkerPress?.(data.id);
        else if (type === 'landmark') props.onLandmarkPress?.(data.id);
        else if (type === 'error') props.onError?.(data.message);
        else if (type === 'move') {
            const { byUser, ...view } = data;
            camera.current = view;
            props.onMove?.({ ...view, byUser });
        }
    };

    const reload = () => {
        ready.current = false;
        webView.current?.reload();
    };

    return (
        <WebView
            ref={webView}
            source={{ uri: map3dPageUrl }}
            style={[styles.map, props.style]}
            originWhitelist={['https://tiles.gebeta.app']}
            onMessage={onMessage}
            onError={(event) => props.onError?.(event.nativeEvent.description)}
            onHttpError={(event) => props.onError?.(`Map page: HTTP ${event.nativeEvent.statusCode}`)}
            onContentProcessDidTerminate={reload}
            onRenderProcessGone={reload}
            androidLayerType="hardware"
            scrollEnabled={false}
            bounces={false}
            overScrollMode="never"
            setSupportMultipleWindows={false}
            nestedScrollEnabled
        />
    );
});

const styles = StyleSheet.create({ map: { flex: 1, backgroundColor: '#e5e7eb' } });
