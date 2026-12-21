import type { ApiContext } from '../../utils/api-context';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { readOptionalJsonBody } from '../../utils/request-body';
import { readSystemSettings, setCurrentSystemSettings, writeSystemSettings, type SystemSettings } from '../../utils/system-settings';

const LOCALES = ['zh-CN', 'en-US'];
const THEME_MODES = ['light', 'dark', 'system'];
const THEME_BRANDS = ['gray', 'red', 'yellow', 'green', 'blue', 'purple'];
const SITE_TITLE_MAX = 60;

function buildSettingsPatch(body: Record<string, unknown>): Partial<SystemSettings> {
    const patch: Partial<SystemSettings> = {};
    if (body.siteTitle !== undefined) {
        const title = String(body.siteTitle).trim();
        if (!title) throw createApiError({ statusCode: 400, statusMessage: '系统标题不能为空' });
        if (title.length > SITE_TITLE_MAX) throw createApiError({ statusCode: 400, statusMessage: `系统标题最长 ${SITE_TITLE_MAX} 个字符` });
        patch.siteTitle = title;
    }
    if (body.defaultLocale !== undefined) {
        const locale = String(body.defaultLocale);
        if (!LOCALES.includes(locale)) throw createApiError({ statusCode: 400, statusMessage: '默认语言不受支持' });
        patch.defaultLocale = locale;
    }
    if (body.themeMode !== undefined) {
        const mode = String(body.themeMode);
        if (!THEME_MODES.includes(mode)) throw createApiError({ statusCode: 400, statusMessage: '默认显示模式不受支持' });
        patch.themeMode = mode;
    }
    if (body.themeBrand !== undefined) {
        const brand = String(body.themeBrand);
        if (!THEME_BRANDS.includes(brand)) throw createApiError({ statusCode: 400, statusMessage: '默认品牌色不受支持' });
        patch.themeBrand = brand;
    }
    return patch;
}

export async function handleGetAdminSystemSettings(c: ApiContext) {
    await requireAdmin(c);
    return c.json(await readSystemSettings());
}

export async function handlePatchAdminSystemSettings(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const patch = buildSettingsPatch(body);
    const next = await writeSystemSettings(patch);
    setCurrentSystemSettings(next);
    return c.json(next);
}
