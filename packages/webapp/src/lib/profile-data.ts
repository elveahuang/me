import type { MeResponse, OrdersResponse } from '@commons/contract';
import { computed, inject, provide, type InjectionKey, type Ref } from 'vue';

export interface ProfilePageData {
    me: MeResponse | null;
    orders: OrdersResponse | null;
    meFailed: boolean;
    ordersFailed: boolean;
}

export interface ProfileInjected {
    me: Readonly<Ref<MeResponse | null>>;
    orders: Readonly<Ref<OrdersResponse | null>>;
}

const PROFILE_KEY: InjectionKey<ProfileInjected> = Symbol('me.profile-data');

export function provideProfileData(data: ProfileInjected) {
    provide(PROFILE_KEY, data);
}

export function useProfileData(): ProfileInjected {
    return inject(PROFILE_KEY, {
        me: computed(() => null),
        orders: computed(() => null),
    });
}
