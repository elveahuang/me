import { createApiError } from './errors';

/**
 * 进程内并发闸门：同一时刻最多 `limit` 个调用在执行，超出的排队等待，等不到 `waitMs` 就以 503 放弃。
 *
 * 用于把整段请求体读进内存的中转上传：不设闸门时 N 个并发 64MB 上传就是 N×64MB 的常驻内存，
 * 而每用户限流（30 次/分钟）挡不住小规模并发。闸门只对「读体 + 写对象存储」这一段生效，
 * 不影响预签名直传（不经过本进程）。
 */
export function createGate(limit: number, waitMs: number, busyMessage: string) {
    let active = 0;
    interface Waiter {
        resolve: () => void;
        reject: (error: unknown) => void;
        timer: ReturnType<typeof setTimeout>;
    }
    const waiters: Waiter[] = [];

    function makeRelease(): () => void {
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const next = waiters.shift();
            if (next) {
                // 名额直接转交给排队者（active 不减不加），避免新来的调用插队把并发顶过上限
                clearTimeout(next.timer);
                next.resolve();
                return;
            }
            active -= 1;
        };
    }

    return {
        async acquire(): Promise<() => void> {
            if (active < limit) {
                active += 1;
                return makeRelease();
            }
            if (waiters.length >= limit) {
                throw createApiError({ statusCode: 503, statusMessage: busyMessage });
            }
            await new Promise<void>((resolve, reject) => {
                const waiter: Waiter = {
                    resolve,
                    reject,
                    timer: setTimeout(() => {
                        const index = waiters.indexOf(waiter);
                        if (index !== -1) waiters.splice(index, 1);
                        reject(createApiError({ statusCode: 503, statusMessage: busyMessage }));
                    }, waitMs),
                };
                waiter.timer.unref?.();
                waiters.push(waiter);
            });
            return makeRelease();
        },
    };
}
