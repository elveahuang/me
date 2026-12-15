/**
 * API 业务异常与统一错误构造器。
 *
 * 与前端 extractApiError / smoke-test 约定对齐：
 * - 实例保留 `.statusCode` 与 `.statusMessage` 属性，兼容测试直接断言及错误日志判别；
 * - server route 错误适配器将其序列化为 `{ statusCode, statusMessage, stack: [], data }` JSON 响应。
 */
export class ApiError extends Error {
    readonly statusCode: number;
    readonly statusMessage: string;
    readonly data?: unknown;

    constructor(input: { statusCode: number; statusMessage: string; data?: unknown }) {
        super(input.statusMessage);
        this.name = 'ApiError';
        this.statusCode = input.statusCode;
        this.statusMessage = input.statusMessage;
        this.data = input.data;
    }
}

export function createApiError(input: { statusCode: number; statusMessage: string; data?: unknown }): ApiError {
    return new ApiError(input);
}
