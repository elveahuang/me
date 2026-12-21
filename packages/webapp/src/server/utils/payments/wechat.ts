import WeChatPay from 'better-wechatpay';
import crypto from 'node:crypto';
import { readEnv, readPemEnv } from '../env';
import { errorLogFields, logger } from '../logger';
import type { CreatePaymentResult, PaymentContext, PaymentProvider, RefundChannelResult, RefundRequest } from './types';

/**
 * 微信支付渠道（better-wechatpay SDK）。
 *
 * 凭据通过环境变量注入（见 .env.example）。PEM 类变量支持单行内联（`\n` 转义）或 `<名称>_PATH` 指向文件：
 * - WECHAT_PAY_APP_ID / WECHAT_PAY_MCH_ID / WECHAT_PAY_API_KEY
 * - WECHAT_PAY_PRIVATE_KEY：商户私钥 apiclient_key.pem
 * - WECHAT_PAY_PUBLIC_KEY：**商户 API 证书** apiclient_cert.pem。SDK 对它执行 X509Certificate 解析并取证书序列号
 *   （请求头 Wechatpay-Serial），所以必须传证书而不是微信支付公钥——历史上这里被注释成「微信支付公钥/平台证书」，
 *   照着配会让 SDK 初始化直接抛错。
 * - WECHAT_PAY_PAYMENT_PUBLIC_KEY + WECHAT_PAY_PUBLIC_KEY_ID：微信支付公钥模式（pub_key.pem 与 PUB_KEY_ID_xxx，成对配置）。
 *   配置后 SDK 不再下载平台证书，回调按公钥 ID 验签；未配置时走平台证书模式（SDK 启动时拉取 /v3/certificates）。
 * - WECHAT_PAY_NOTIFY_URL（可选，默认 {BETTER_AUTH_URL}/api/pay/notify/wechat）
 *
 * 支付方式路由：
 * - 微信内浏览器 + 有 openid → JSAPI（返回 WeixinJSBridge 拉起参数）
 * - 移动端浏览器 → H5（返回跳转链接）
 * - 桌面浏览器 → Native 扫码（返回 code_url，前端渲染二维码）
 */

/**
 * 等待 SDK 初始化（即平台证书预取）的上限。
 *
 * `/api/pay/notify/wechat` 是无登录态、可被反复触发的入口，而初始化要出网访问微信；
 * 不设上限等于把「外部依赖挂起」直接转成本进程的常驻请求占用。
 * 与 `utils/wechat.ts` 的微信开放接口超时保持同量级。
 */
const SDK_INIT_WAIT_MS = 10_000;

const INIT_TIMED_OUT = Symbol('wechat-pay-init-timeout');

async function raceInit<T>(pending: Promise<T>, ms: number): Promise<T | typeof INIT_TIMED_OUT> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([pending, new Promise<typeof INIT_TIMED_OUT>((resolve) => (timer = setTimeout(() => resolve(INIT_TIMED_OUT), ms)))]);
    } finally {
        clearTimeout(timer);
    }
}

export class WechatPayProvider implements PaymentProvider {
    code = 'wechat';

    private client: Promise<WeChatPay | null> | null = null;
    private misconfigWarned = false;

    private readPrivateKey(): string | null {
        return readPemEnv('WECHAT_PAY_PRIVATE_KEY');
    }

    /** 商户 API 证书 apiclient_cert.pem（变量名沿用历史，语义是证书而不是公钥） */
    private readMerchantCertificate(): string | null {
        return readPemEnv('WECHAT_PAY_PUBLIC_KEY');
    }

    private readPaymentPublicKey(): string | null {
        return readPemEnv('WECHAT_PAY_PAYMENT_PUBLIC_KEY');
    }

    /**
     * 配置缺失的说明；配置齐全返回 null。
     * 公钥模式必须成对配置：只配一半时 SDK 会回退平台证书模式，回调验签必然失败，与其运行期报错不如启动期说清楚。
     */
    private configProblem(): string | null {
        if (!readEnv('WECHAT_PAY_APP_ID') || !readEnv('WECHAT_PAY_MCH_ID') || !readEnv('WECHAT_PAY_API_KEY'))
            return '缺少 WECHAT_PAY_APP_ID / WECHAT_PAY_MCH_ID / WECHAT_PAY_API_KEY';
        if (!this.readPrivateKey()) return '缺少商户私钥 WECHAT_PAY_PRIVATE_KEY';
        const merchantCert = this.readMerchantCertificate();
        // better-wechatpay 无论是平台证书模式还是微信支付公钥模式，初始化都必须用商户 API 证书提取请求头序列号
        if (!merchantCert) return '缺少商户 API 证书 WECHAT_PAY_PUBLIC_KEY（apiclient_cert.pem）';
        if (!merchantCert.includes('BEGIN CERTIFICATE')) {
            return 'WECHAT_PAY_PUBLIC_KEY 必须是商户 API 证书 apiclient_cert.pem（须含 BEGIN CERTIFICATE），不是微信支付公钥 pub_key.pem';
        }
        const paymentPublicKey = this.readPaymentPublicKey();
        const publicKeyId = readEnv('WECHAT_PAY_PUBLIC_KEY_ID');
        if (Boolean(paymentPublicKey) !== Boolean(publicKeyId)) return '微信支付公钥模式需要同时配置 WECHAT_PAY_PAYMENT_PUBLIC_KEY 与 WECHAT_PAY_PUBLIC_KEY_ID';
        return null;
    }

    private isReady(): boolean {
        return this.configProblem() === null;
    }

    isConfigured(): boolean {
        return this.isReady();
    }

    /**
     * 取回**已完成初始化**的 SDK；渠道未配置或初始化失败返回 null。
     *
     * 不能再用 `new WeChatPay(...)`：构造器会发起 `GET /v3/certificates` 预取平台证书，
     * 但**没有任何人 await 那个 promise**，而 `CertificateManager.fetchCertificates` 在记录之后
     * 原样 `throw`。于是商户号/证书不匹配、微信侧 5xx 或一次网络抖动都会以 unhandledRejection
     * 落到 `server/bootstrap.ts` 的 `process.exit(1)`——一次下单请求就能把整个服务
     * 进程连同所有在途流式会话带走。第二个坑是冷启动竞态：证书还没到货时，第一条真实回调会在
     * `Verifier.verify()` 里因为 `platformCertificates` 仍为空而验签失败。
     *
     * `WeChatPay.initialize()` 是官方等待入口（内部 await 同一条 initPromise），外层再 catch 住：
     * 失败既不逃逸，也不被缓存成「支付永久不可用」（下次调用会重试）。
     */
    async ready(): Promise<WeChatPay | null> {
        if (!this.isReady()) {
            // 未配置是常态（没接微信支付的部署），不算错误；公钥模式只配了一半或把公钥错填成证书才告警
            const problem = this.configProblem();
            if ((problem?.includes('同时配置') || problem?.includes('BEGIN CERTIFICATE')) && !this.misconfigWarned) {
                this.misconfigWarned = true;
                logger.warn('wechat_pay.misconfigured', { problem });
            }
            return null;
        }
        if (!this.client) {
            this.client = this.createClient().catch((error) => {
                this.client = null;
                logger.error('wechat_pay.sdk_init_failed', errorLogFields(error));
                return null;
            });
        }
        // 超时只放弃「等待」，不放弃那次初始化：在途 promise 仍留在缓存里，下一次调用（微信会重试
        // 回调）继续等同一条预取，既不会每次重开一条外呼，也不会因为这里返回 null 就把它判为失败。
        const verdict = await raceInit(this.client, SDK_INIT_WAIT_MS);
        return verdict === INIT_TIMED_OUT ? null : verdict;
    }

    private async createClient(): Promise<WeChatPay> {
        const merchantCertificate = this.readMerchantCertificate()!;
        if (!merchantCertificate.includes('BEGIN CERTIFICATE')) {
            throw new Error('WECHAT_PAY_PUBLIC_KEY 必须是商户 API 证书 apiclient_cert.pem（SDK 从中读取证书序列号），不是微信支付公钥 pub_key.pem');
        }
        return WeChatPay.initialize({
            config: {
                appId: readEnv('WECHAT_PAY_APP_ID')!,
                mchId: readEnv('WECHAT_PAY_MCH_ID')!,
                apiKey: readEnv('WECHAT_PAY_API_KEY')!,
                privateKey: this.readPrivateKey()!,
                publicKey: merchantCertificate,
                // 公钥模式：两者同时给出时 SDK 跳过平台证书下载，回调按 publicKeyId 验签
                paymentPublicKey: this.readPaymentPublicKey() ?? undefined,
                publicKeyId: readEnv('WECHAT_PAY_PUBLIC_KEY_ID'),
                notifyUrl: this.defaultNotifyUrl(),
            },
        });
    }

    private defaultNotifyUrl(): string {
        return readEnv('WECHAT_PAY_NOTIFY_URL') ?? `${readEnv('BETTER_AUTH_URL') ?? 'http://localhost:3000'}/api/pay/notify/wechat`;
    }

    /** SDK 实例与 webhook 验签共用（避免重复初始化） */
    static shared(): WechatPayProvider {
        if (!WechatPayProvider.instance) WechatPayProvider.instance = new WechatPayProvider();
        return WechatPayProvider.instance;
    }
    private static instance: WechatPayProvider | null = null;

    async createPayment(ctx: PaymentContext): Promise<CreatePaymentResult> {
        const client = await this.ready();
        if (!client) {
            // 调用方（billing 下单）会记日志并统一转成 502，这里抛普通错误、不带渠道细节
            throw new Error('微信支付未配置或初始化失败');
        }
        const inWechat = /MicroMessenger/i.test(ctx.userAgent);

        if (inWechat && ctx.openid) {
            // 公众号内 JSAPI 支付
            const result = (await client.jsapi.create({
                out_trade_no: ctx.orderNo,
                description: ctx.description,
                amount_cents: ctx.amountCents,
                openid: ctx.openid,
            })) as { prepay_id: string };
            return {
                provider: this.code,
                mode: 'jsapi',
                jsapiParams: this.signJsapi(result.prepay_id),
            };
        }

        // 移动端浏览器：H5 支付（跳转微信 App 完成支付后回到引导页）
        if (/Mobi|Android|iPhone|iPad/i.test(ctx.userAgent)) {
            const result = (await client.h5.create({
                out_trade_no: ctx.orderNo,
                description: ctx.description,
                amount_cents: ctx.amountCents,
                payer_client_ip: ctx.clientIp ?? '127.0.0.1',
                h5_info: {
                    type: 'Wap',
                    app_name: 'ME',
                    app_url: readEnv('BETTER_AUTH_URL') ?? 'https://localhost:3000',
                },
            })) as { h5_url: string };
            return { provider: this.code, mode: 'redirect', payUrl: result.h5_url };
        }

        // 桌面浏览器：Native 扫码支付
        const result = (await client.native.create({
            out_trade_no: ctx.orderNo,
            description: ctx.description,
            amount_cents: ctx.amountCents,
        })) as { code_url: string };
        return { provider: this.code, mode: 'qrcode', payUrl: result.code_url };
    }

    /** 生成 JSAPI 拉起签名（RSA-SHA256：appid\ntimeStamp\nnonceStr\npackage\n） */
    private signJsapi(prepayId: string): CreatePaymentResult['jsapiParams'] {
        const privateKey = this.readPrivateKey()!;
        const appId = readEnv('WECHAT_PAY_APP_ID')!;
        const timeStamp = Math.floor(Date.now() / 1000).toString();
        const nonceStr = crypto.randomBytes(16).toString('hex');
        const pkg = `prepay_id=${prepayId}`;
        const message = `${appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`;
        const paySign = crypto.createSign('RSA-SHA256').update(message).sign(privateKey, 'base64');
        return { appId, timeStamp, nonceStr, package: pkg, signType: 'RSA', paySign };
    }

    async queryOrder(orderNo: string): Promise<'SUCCESS' | 'NOTPAY' | 'CLOSED' | 'UNKNOWN' | null> {
        const client = await this.ready();
        if (!client) return null;
        try {
            const result = (await client.native.query({ out_trade_no: orderNo })) as { trade_state?: string };
            const state = result.trade_state ?? 'UNKNOWN';
            if (state === 'SUCCESS') return 'SUCCESS';
            if (state === 'CLOSED' || state === 'REVOKED' || state === 'PAYERROR') return 'CLOSED';
            if (state === 'NOTPAY') return 'NOTPAY';
            return 'UNKNOWN';
        } catch {
            return null;
        }
    }

    /** 关单；返回 false 表示渠道侧拒绝（常见为用户已支付），调用方此时不应本地置 closed */
    async closeOrder(orderNo: string): Promise<boolean> {
        const client = await this.ready();
        if (!client) return false;
        try {
            await client.native.close(orderNo);
            return true;
        } catch (e) {
            logger.warn('wechat_pay.close_order_failed', { orderNo, ...errorLogFields(e) });
            return false;
        }
    }

    /** 申请全额退款 */
    async refund(req: RefundRequest): Promise<RefundChannelResult> {
        const client = await this.ready();
        if (!client) {
            throw new Error('微信支付未配置或初始化失败');
        }
        const notifyUrl = this.defaultNotifyUrl();
        const res = await client.native.refund({
            out_trade_no: req.orderNo,
            transaction_id: req.providerTradeNo,
            out_refund_no: req.refundNo,
            reason: req.reason,
            notify_url: notifyUrl,
            refund_cents: req.amountCents,
            total_cents: req.amountCents,
        });
        return {
            refundId: res.refund_id,
            refundNo: res.out_refund_no,
            status: res.status,
        };
    }

    /** 查询单笔退款状态 */
    async queryRefund(refundNo: string): Promise<RefundChannelResult | null> {
        const client = await this.ready();
        if (!client) return null;
        try {
            const res = await client.native.queryRefund({ out_refund_no: refundNo });
            return {
                refundId: res.refund_id,
                refundNo: res.out_refund_no,
                status: res.status,
            };
        } catch {
            return null;
        }
    }
}
