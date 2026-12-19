import { alertController, toastController } from '@ionic/vue';
import { useI18n } from 'vue-i18n';

/**
 * 用 Ionic 弹窗替代原生 window.confirm / window.alert。
 *
 * 原生对话框在 Capacitor 的 WKWebView / Android WebView 里样式不统一、会阻塞 JS，
 * 部分构建下 confirm 甚至直接返回 undefined，导致「确认删除」永远走不下去。
 * 这里统一走 Ionic 的控制器，取消/确认文案随当前语言走。
 */
export function useDialog() {
    const { t } = useI18n();

    /** 同一时刻只保留一个确认框：连点删除会叠出两层，用户确认第一层后第二层仍悬在页面上等答复 */
    let confirming = false;
    let prompting = false;

    /** 返回用户是否点击了确认 */
    function confirmDialog(message: string): Promise<boolean> {
        if (confirming) return Promise.resolve(false);
        confirming = true;
        return new Promise((resolve) => {
            // 结算必须成对地把 confirming 放回去，否则一次异常就把后续所有确认框永久锁死
            const settle = (confirmed: boolean) => {
                confirming = false;
                resolve(confirmed);
            };
            // 按钮 handler 只记录意向，resolve 统一等 onDidDismiss：
            // 点遮罩/滑动关闭等非按钮途径不会执行 handler，只靠 handler 会让 await 方（如删除确认）永久挂起
            let confirmed = false;
            try {
                // 结算只走 resolve：create()/present() 抛错（overlay 容器缺失、连续快速创建）时
                // 由 catch 以 false 结算，await 方拿到的永远是值而不是 rejection
                void alertController
                    .create({
                        message,
                        buttons: [
                            { text: t('common.cancel'), role: 'cancel' },
                            { text: t('common.confirm'), handler: () => (confirmed = true) },
                        ],
                    })
                    .then(async (alert) => {
                        await alert.present();
                        await alert.onDidDismiss();
                        settle(confirmed);
                    })
                    // 原先没有这一条：上面的链抛错时走不到 settle，await 方永久卡住——退出登录/删除变成点了没反应
                    .catch(() => settle(false));
            } catch {
                // create() 的参数构造若同步抛错，不包住会让外层 Promise 以 reject 结算
                settle(false);
            }
        });
    }

    /**
     * 带单行输入的确认弹窗，替代原生 window.prompt。
     * 确认返回去掉首尾空白后的字符串，取消或直接关闭返回 null。
     */
    function promptDialog(message: string, defaultValue = '', placeholder = ''): Promise<string | null> {
        if (prompting) return Promise.resolve(null);
        prompting = true;
        return new Promise((resolve) => {
            const settle = (value: string | null) => {
                prompting = false;
                resolve(value);
            };
            let confirmed = false;
            let typed = defaultValue;
            try {
                // 与 confirmDialog 同理：任何路径都以值 resolve，绝不 reject
                void alertController
                    .create({
                        header: message,
                        inputs: [
                            {
                                name: 'value',
                                type: 'text',
                                value: defaultValue,
                                placeholder,
                                attributes: { maxlength: 100 },
                            },
                        ],
                        buttons: [
                            { text: t('common.cancel'), role: 'cancel' },
                            {
                                text: t('common.confirm'),
                                handler: (data: { value?: string }) => {
                                    typed = String(data?.value ?? '');
                                    confirmed = true;
                                },
                            },
                        ],
                    })
                    .then(async (alert) => {
                        await alert.present();
                        const result = await alert.onDidDismiss();
                        // handler 未触发（遮罩/返回键关闭）时按取消处理，绝不把默认值当成用户确认
                        const value = confirmed ? String((result.data as { values?: { value?: string } } | undefined)?.values?.value ?? typed) : null;
                        settle(value === null ? null : value.trim());
                    })
                    .catch(() => settle(null));
            } catch {
                settle(null);
            }
        });
    }

    /** 轻量提示，自动消失 */
    function toast(message: string, duration = 2000): void {
        // present() 返回的 Promise 必须兜住：overlay 容器缺失等情况下它会 reject，
        // 而 toast 的调用处都是不 await 的语句，未处理的拒绝会成为未处理异常
        void toastController
            .create({ message, duration, position: 'bottom' })
            .then((toastEl) => toastEl.present())
            .catch(() => {
                // 提示只是辅助反馈，弹不出来时静默，不打断调用方的流程
            });
    }

    return { confirmDialog, promptDialog, toast };
}
