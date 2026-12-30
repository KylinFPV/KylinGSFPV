// Changelog dialog opened by clicking the version badge on the start page. Entries are kept here
// (newest first); Chinese is displayed first, followed immediately by the matching English text.
import { h } from './dom';
import { t } from '../i18n';
import { APP_NAME } from '../app-info';

interface Entry {
    version: string;
    date: string;
    zh: string[];
    en: string[];
}

const ENTRIES: readonly Entry[] = [
    {
        version: '0.1.13f1b1-alpha', date: '2026-12-30',
        zh: ['修复靠近自定义 3D 物体时表面过早消失、降低不透明度后物体完全消失的问题。恢复大视场角下的移动、旋转和缩放手柄。', '加载默认 SuperSplat 场景时，点击取消或按 Esc 可返回场景选择页，避免重新载入同一场景。'],
        en: ['Keep custom 3D objects visible at close range and render partial opacity correctly. Restore move, rotate and scale handles at wide fields of view.', 'Click Cancel or press Esc while the default SuperSplat scene loads to return to the scene picker without reloading the same scene.']
    },
    { version: '0.1.13-alpha', date: '2026-12-26', zh: ['鼠标滚轮调整视场角，底部滑条在停止调节两秒后淡出。场景开场采用约十秒的青蓝扫描过渡，可随时接管镜头。'], en: ['Use the wheel to adjust FOV. The readout fades after two seconds of inactivity. Take over the camera at any point during the ten-second scene reveal.'] },
    {
        version: '0.1.12-alpha-f6b3', date: '2026-12-25',
        zh: ["打开场景时，青蓝色扫描带在约 10 秒内逐步呈现画面。随时操作即可接管镜头。支持自动加载场景天空盒，并提供多云和日落预设。"],
        en: ["A blue scan reveals the scene over about 10 seconds. Take control at any time. Scene skyboxes load automatically, with partly cloudy and sunset presets available."]
    },
    {
        "version": "0.1.12-alpha",
        "date": "2026-12-24",
        "zh": [
            "稳定场景身份和标注保存；修复切换场景时的旧链接和下载状态。关闭使用统计和反馈上传。",
        ],
        "en": [
            "Stable scene identity and annotation storage; fix stale links and download state when switching scenes. Disable usage analytics and feedback uploads.",
        ]
    },
    {
        "version": "0.1.11",
        "date": "2026-12-24",
        "zh": [
            "首页新增知天下模型链接、作品 ID 和精选列表。"
        ],
        "en": [
            "Add Zhitianxia model links, IDs and featured models to the home page."
        ]
    },
    {
        "version": "0.1.10",
        "date": "2026-12-24",
        "zh": [
            "暂停菜单新增返回首页，避免重新进入默认场景。"
        ],
        "en": [
            "Add Back to home without reopening the default scene."
        ]
    },
    {
        "version": "0.1.9",
        "date": "2026-12-24",
        "zh": [
            "知天下模型使用作品的默认相机视角。"
        ],
        "en": [
            "Use the provider default camera for Zhitianxia models."
        ]
    },
    {
        "version": "0.1.8",
        "date": "2026-12-24",
        "zh": [
            "修复知天下部分场景方向错误。"
        ],
        "en": [
            "Fix orientation of affected Zhitianxia scenes."
        ]
    },
    {
        "version": "0.1.7",
        "date": "2026-12-23",
        "zh": [
            "支持通过知天下作品 ID 和链接加载场景。"
        ],
        "en": [
            "Add experimental Zhitianxia scene loading from model IDs and links."
        ]
    },
    {
        "version": "0.1.6",
        "date": "2026-12-23",
        "zh": [
            "新增三轴变换手柄，标注在正常视角保持可见；支持配置默认场景。"
        ],
        "en": [
            "Add transform handles, retain annotations in the normal view and support configurable default scenes."
        ]
    },
    {
        "version": "0.1.5",
        "date": "2026-12-23",
        "zh": [
            "新增自定义 3D 物体、场景标注和 CSV 交换；完善取景缩放及版本入口。"
        ],
        "en": [
            "Add custom 3D objects, scene annotations and CSV exchange; refine framing zoom and version information."
        ]
    },
    {
        "version": "0.1.4",
        "date": "2026-12-22",
        "zh": [
            "重做品牌与首页，本地文件优先，明确 SuperSplat 链接入口。"
        ],
        "en": [
            "Redesign the branded home page, prioritize local files and clarify the SuperSplat entry."
        ]
    },
    {
        "version": "0.1.3",
        "date": "2026-12-22",
        "zh": [
            "完善全景取景、小行星视图及鼠标控制；更名为 KylinGSFPV。"
        ],
        "en": [
            "Refine panoramic framing, little-planet view and mouse controls; rename to KylinGSFPV."
        ]
    },
    {
        "version": "0.1.2",
        "date": "2026-12-22",
        "zh": [
            "新增简体中文、本地场景加载、天空盒和取景模式。"
        ],
        "en": [
            "Add Simplified Chinese, local scene loading, skybox import and framing mode."
        ]
    },
    {
        "version": "0.1.1",
        "date": "2026-12-22",
        "zh": [
            "基于 ShramkoGSFPV v0.1.0 创建 fork。"
        ],
        "en": [
            "Create the fork from ShramkoGSFPV v0.1.0."
        ]
    }
];

/** Open the changelog dialog inside `parent`; closes on Esc, the close button or a click outside. */
export function openChangelog(parent: HTMLElement): void {
    const old = parent.querySelector('[data-testid="changelog-backdrop"]');
    if (old) (old as HTMLElement & { __close?: () => void }).__close?.();
    const entries = h('div', { class: 'changelog-entries' });
    for (const e of ENTRIES) {
        const items = e.zh.flatMap((line, i) => [h('li', { lang: 'zh-CN' }, line), h('li', { lang: 'en' }, e.en[i] ?? '')]);
        entries.append(h('section', { class: 'changelog-entry' },
            h('h3', {}, h('span', { class: 'changelog-ver' }, `v${e.version}`), h('span', { class: 'changelog-date' }, e.date)),
            h('ul', {}, ...items)));
    }
    const closeBtn = h('button', { type: 'button', class: 'panel-x changelog-close', 'aria-label': t('common.close'), title: t('common.close'), 'data-action': 'changelog-close' }, '×');
    const dialog = h('div', { class: 'changelog-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${APP_NAME} ${t('home.changelog')}`, 'data-testid': 'changelog-dialog' },
        h('div', { class: 'changelog-head' },
            h('h2', {}, `${APP_NAME} ${t('home.changelog')}`, h('span', { class: 'changelog-current' }, `v${ENTRIES[0].version}`)),
            closeBtn),
        h('div', { class: 'changelog-body' }, entries));
    const backdrop = h('div', { class: 'changelog-backdrop', 'data-testid': 'changelog-backdrop' }, dialog) as HTMLDivElement & { __close?: () => void };
    const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
        }
    };
    const close = (): void => {
        removeEventListener('keydown', onKey, true);
        backdrop.remove();
    };
    backdrop.__close = close;
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    closeBtn.addEventListener('click', close);
    addEventListener('keydown', onKey, true);
    parent.append(backdrop);
    closeBtn.focus({ preventScroll: true });
}
