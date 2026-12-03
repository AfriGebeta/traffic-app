export interface GeocodingPlace {
    id: string;
    name: string;
    display_name: string;
    category: string;
    location: {
        lat: number;
        lng: number;
    };
    address: {
        city?: string;
        country: string;
        country_code: string;
    };
    latitude: number;
    longitude: number;
    Country: string;
    City: string;
    District?: string;
    type: string;
    image?: string;
    businessId?: string | null;
    promoted?: boolean;
    hasOffers?: boolean;
    offer?: GeocodingOffer | null;
}

export interface GeocodingOffer {
    id: string;
    text: string;
    badge: string;
    studentsOnly: boolean;
    availableNow: boolean;
}

export interface GeocodingResponse {
    msg: string;
    data: GeocodingPlace[];
}

export type Costing = 'auto' | 'bicycle' | 'pedestrian' | 'truck';

export interface NavigationRequest {
    origin: [number, number];
    destination: [number, number];
    costing?: Costing;
    waypoints?: [number, number][];
    alternative?: boolean;
    skipClientToken?: boolean;
}

export interface Maneuver {
    type: number;
    instruction: string;
    verbal_succinct_transition_instruction: string;
    verbal_pre_transition_instruction: string;
    verbal_post_transition_instruction: string;
    bearing_after: number;
    time: number;
    length: number;
    cost: number;
    begin_shape_index: number;
    end_shape_index: number;
    travel_mode: string;
    travel_type: string;
}

export interface LegSummary {
    has_time_restrictions: boolean;
    has_toll: boolean;
    has_highway: boolean;
    has_ferry: boolean;
    min_lat: number;
    min_lon: number;
    max_lat: number;
    max_lon: number;
    time: number;
    length: number;
    cost: number;
}

export interface Leg {
    maneuvers: Maneuver[];
    summary: LegSummary;
    shape: string;
}

export interface TripLocation {
    type: string;
    lat: number;
    lon: number;
    original_index: number;
}

export interface Trip {
    locations: TripLocation[];
    legs: Leg[];
    summary: LegSummary;
    status_message: string;
    status: number;
    units: string;
    language: string;
}

export interface NavigationResponse {
    data: {
        trip: Trip;
        alternates?: Array<{ trip: Trip }>;
    };
}
