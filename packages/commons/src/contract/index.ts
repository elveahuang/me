/**
 * Web / Mobile 共用契约层（webapp 与 mobile 通过构建别名 `@commons/contract` 引用）。
 *
 * 按领域拆分为子模块，由此入口统一 re-export，外部导入路径保持不变；
 * 全部子模块必须零 DOM / 零框架依赖（由 `tsconfig.contract.json` 静态守护）。
 */

export * from './billing';
export * from './chat';
export * from './format';
export * from './media';
export * from './theme';
export * from './types';
export * from './upload';
