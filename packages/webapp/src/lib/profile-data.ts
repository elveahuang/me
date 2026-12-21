import type { MeResponse, OrdersResponse } from '@commons/contract';
import { inject, provide, type InjectionKey, type Ref } from 'vue';

export interface ProfilePageData {
    me: MeResponse | null;
    orders: OrdersResponse | null;
    meFailed: boolean;
    ordersFailed: boolean;
}

export interface ProfileInjected {
    me: Ref<MeResponse | null>;
    orders: Ref<OrdersResponse | null>;
}

const PROFILE_KEY: InjectionKey<ProfileInjected> = Symbol('me.profile-data');

export function provideProfileData(data: ProfileInjected) {
    provide(PROFILE_KEY, data);
}

export function useProfileData(): ProfileInjected {
    return inject(PROFILE_KEY, {
        me: { value: null } as unknown as Ref<MeResponse | null>,
        orders: { value: null } as unknown as Ref<OrdersResponse | null>,
    });
}
